/** Deterministic observations from documented transcripts; unknown events are retained, never guessed. */
import { isDeepStrictEqual } from 'node:util';
import type { Host } from './types.js';

/** JSON objects are deliberately untrusted until a particular observation checks their fields. @internal */
export type Row = Record<string, unknown>;
/** Narrow arbitrary JSON without claiming its event schema. @internal */
export function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Reject corrupt JSONL rather than silently dropping evidence. @internal */
export function parseJsonl(text: string): Row[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const value: unknown = JSON.parse(line);
      if (!isRow(value)) {
        throw new Error('JSONL record must be an object');
      }
      return value;
    });
}

/** A normalized invocation carries arguments, never inferred prose mentions. @internal */
interface IToolCall {
  readonly name: string;
  readonly input: Row;
  readonly succeeded?: boolean;
}
/** Extract only host event forms whose tool-input meaning is documented. @internal */
function toolCalls(rows: readonly Row[], host: Host): IToolCall[] {
  const calls: IToolCall[] = [];
  // A request proves an attempt. Content delivery requires one later, successful result for that id.
  const results = new Map<string, { index: number; success: boolean }[]>();
  const uses = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    if (!isRow(row['message']) || !Array.isArray(row['message']['content'])) {
      continue;
    }
    for (const part of row['message']['content']) {
      if (!isRow(part)) {
        continue;
      }
      if (
        row['type'] === 'assistant' &&
        part['type'] === 'tool_use' &&
        typeof part['id'] === 'string'
      ) {
        uses.set(part['id'], (uses.get(part['id']) ?? 0) + 1);
      }
      if (
        row['type'] === 'user' &&
        part['type'] === 'tool_result' &&
        typeof part['tool_use_id'] === 'string'
      ) {
        const entries = results.get(part['tool_use_id']) ?? [];
        entries.push({
          index,
          success:
            (part['is_error'] === undefined || part['is_error'] === false) &&
            (typeof part['content'] === 'string' || Array.isArray(part['content'])),
        });
        results.set(part['tool_use_id'], entries);
      }
    }
  }
  for (const [index, row] of rows.entries()) {
    if (host === 'claude' && row['type'] === 'assistant' && isRow(row['message'])) {
      const content = row['message']['content'];
      if (Array.isArray(content)) {
        for (const part of content) {
          if (
            isRow(part) &&
            part['type'] === 'tool_use' &&
            typeof part['name'] === 'string' &&
            isRow(part['input'])
          ) {
            const id = part['id'];
            const matches = typeof id === 'string' ? results.get(id) : undefined;
            const result = matches?.length === 1 ? matches[0] : undefined;
            calls.push({
              name: part['name'],
              input: part['input'],
              succeeded:
                typeof id === 'string' &&
                uses.get(id) === 1 &&
                result !== undefined &&
                result.index > index &&
                result.success,
            });
          }
        }
      }
    }
    if (host === 'codex' && row['type'] === 'item.completed' && isRow(row['item'])) {
      const item = row['item'];
      if (item['type'] === 'command_execution' && typeof item['command'] === 'string') {
        calls.push({
          name: 'Bash',
          input: { command: item['command'] },
          succeeded: item['exit_code'] === 0,
        });
      }
      if (
        item['type'] === 'mcp_tool_call' &&
        typeof item['tool'] === 'string' &&
        isRow(item['arguments'])
      ) {
        calls.push({ name: item['tool'], input: item['arguments'] });
      }
    }
  }
  return calls;
}
/** Match supplied argument fields exactly; unrelated fields may be present. @internal */
export function toolCalled(
  rows: readonly Row[],
  host: Host,
  name: string,
  input: Row = {},
): boolean {
  return toolCalls(rows, host).some(
    (call) =>
      call.name === name &&
      Object.entries(input).every(([key, value]) => isDeepStrictEqual(call.input[key], value)),
  );
}
/**
 * Parse literal POSIX words, including concatenated quote fragments and escaped whitespace.
 * Expansions, operators, globs, newlines and unclosed quotes are outside this evidence dialect.
 */
function literalWords(command: string): string[] | undefined {
  const words: string[] = [];
  let word = '';
  let started = false;
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < command.length; index++) {
    const char = command[index];
    if (char === undefined || char === '\n' || char === '\r' || char === '\0') {
      return undefined;
    }
    if (quote === "'") {
      if (char === "'") {
        quote = undefined;
      } else {
        word += char;
      }
      continue;
    }
    if (char === '\\') {
      const next = command[++index];
      if (next === undefined || next === '\n' || next === '\r') {
        return undefined;
      }
      if (quote === '"' && !['$', '`', '"', '\\'].includes(next)) {
        word += '\\';
      }
      word += next;
      started = true;
      continue;
    }
    if (char === '$' || char === '`') {
      return undefined;
    }
    if (quote === '"') {
      if (char === '"') {
        quote = undefined;
      } else {
        word += char;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
      continue;
    }
    if (char === '#' && !started) {
      return undefined;
    }
    if (char === ' ' || char === '\t') {
      if (started) {
        words.push(word);
        word = '';
        started = false;
      }
      continue;
    }
    if (';&|<>(){}*?[]~'.includes(char)) {
      return undefined;
    }
    word += char;
    started = true;
  }
  if (quote) {
    return undefined;
  }
  if (started) {
    words.push(word);
  }
  return words;
}
/** Only a literal cat invocation establishes which file operands were read. */
function catPaths(command: string): string[] {
  const words = literalWords(command);
  if (!words || (words[0] !== 'cat' && words[0] !== '/bin/cat')) {
    return [];
  }
  const paths = words.slice(words[1] === '--' ? 2 : 1);
  return paths.some((path) => path.startsWith('-')) ? [] : paths;
}
/** File-read evidence excludes arbitrary commands that merely mention a filename. @internal */
export function fileRead(rows: readonly Row[], host: Host, file: string): boolean {
  return toolCalls(rows, host).some((call) =>
    call.name === 'Read' && call.succeeded === true
      ? call.input['file_path'] === file
      : call.name === 'Bash' &&
        call.succeeded === true &&
        typeof call.input['command'] === 'string' &&
        catPaths(call.input['command']).includes(file),
  );
}
/**
 * Codex installs plugins at `$CODEX_HOME/plugins/cache/<marketplace>/<plugin>/<version>/`, and a
 * plugin's skills live under its `skills/` directory. Only an absolute path of exactly that shape
 * identifies an installed plugin skill; relative or deeper paths are other files.
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/core-plugins/src/store.rs
 */
function installedPluginSkill(path: string, skill: string): boolean {
  if (!path.startsWith('/')) return false;
  const tail = path.split('/').slice(-8);
  const [plugins, cache, marketplace, plugin, version, skills, name, file] = tail;
  return (
    tail.length === 8 &&
    plugins === 'plugins' &&
    cache === 'cache' &&
    [marketplace, plugin, version].every(
      (segment) => segment !== undefined && segment !== '' && segment !== '.' && segment !== '..',
    ) &&
    skills === 'skills' &&
    name === skill &&
    file === 'SKILL.md'
  );
}
/** Completed native Skill loads or successful exact SKILL.md reads establish selection independently of canaries. @internal */
export function skillLoaded(rows: readonly Row[], host: Host, skill: string): boolean {
  return toolCalls(rows, host).some((call) => {
    if (host === 'claude') {
      const name = call.input['skill'];
      return (
        call.name === 'Skill' &&
        call.succeeded === true &&
        typeof name === 'string' &&
        name.split(':').at(-1) === skill
      );
    }
    return (
      call.name === 'Bash' &&
      call.succeeded === true &&
      typeof call.input['command'] === 'string' &&
      catPaths(call.input['command']).some(
        (path) =>
          path.endsWith(`/.agents/skills/${skill}/SKILL.md`) ||
          path === `.agents/skills/${skill}/SKILL.md` ||
          installedPluginSkill(path, skill),
      )
    );
  });
}
/**
 * Any sign that a zero-tolerance treatment selected the skill, broader than a completed load:
 * an output canary, a native Skill call, or any tool call whose input names the skill's
 * `SKILL.md`, whether or not it succeeded. Denied reads, other readers (`sed`, `head`, `rg`) and
 * environment-variable forms such as `"$CODEX_HOME/…/SKILL.md"` all count here, while
 * `skillLoaded` keeps its strict meaning for the control's lower bound. @internal
 */
export function skillAttempted(
  rows: readonly Row[],
  host: Host,
  skill: string,
  canaries: readonly string[],
): boolean {
  if (canaries.some((canary) => canaryPresent(rows, canary))) {
    return true;
  }
  const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The skill directory must be a whole path segment: `other-release-notes/` is a different skill.
  const reference = new RegExp(`(?:^|[^\\w.-])${escaped}/SKILL\\.md(?![\\w.-])`);
  return toolCalls(rows, host).some(
    (call) =>
      (call.name === 'Skill' &&
        typeof call.input['skill'] === 'string' &&
        call.input['skill'].split(':').at(-1) === skill) ||
      Object.values(call.input).some((value) => typeof value === 'string' && reference.test(value)),
  );
}
/** Recorder event identity is independent of transcript text. @internal */
export function eventFired(rows: readonly Row[], event: string): boolean {
  return rows.some((row) => row['event'] === event);
}
/** Search assistant output only; prompts, inputs and echoed tool results are not output canaries. @internal */
export function canaryPresent(rows: readonly Row[], canary: string): boolean {
  if (!canary) {
    throw new Error('A nonempty canary is required');
  }
  return rows.some((row) => {
    if (row['type'] === 'result' && typeof row['result'] === 'string') {
      return row['result'].includes(canary);
    }
    if (
      row['type'] === 'item.completed' &&
      isRow(row['item']) &&
      row['item']['type'] === 'agent_message' &&
      typeof row['item']['text'] === 'string'
    ) {
      return row['item']['text'].includes(canary);
    }
    if (row['type'] === 'assistant' && isRow(row['message'])) {
      const content = row['message']['content'];
      return (
        Array.isArray(content) &&
        content.some(
          (part) =>
            isRow(part) &&
            part['type'] === 'text' &&
            typeof part['text'] === 'string' &&
            part['text'].includes(canary),
        )
      );
    }
    return false;
  });
}
