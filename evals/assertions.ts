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
  for (const row of rows) {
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
            calls.push({ name: part['name'], input: part['input'] });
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
/** Recognize conservative cat reads; arbitrary shell syntax requires recorder evidence or a new adapter. */
function catPaths(command: string): string[] {
  const simple = /^(?:cat|\/bin\/cat)\s+(.+)$/.exec(command);
  if (!simple?.[1] || /[;&|<>`$\n]/.test(simple[1])) {
    return [];
  }
  const paths = Array.from(
    simple[1].matchAll(/'([^']*)'|"([^"]*)"|([^\s]+)/g),
    (match) => match[1] ?? match[2] ?? match[3] ?? '',
  );
  if (paths[0] === '--') {
    return paths.slice(1);
  }
  return paths.some((path) => path.startsWith('-')) ? [] : paths;
}
/** File-read evidence excludes arbitrary commands that merely mention a filename. @internal */
export function fileRead(rows: readonly Row[], host: Host, file: string): boolean {
  return toolCalls(rows, host).some((call) =>
    call.name === 'Read'
      ? call.input['file_path'] === file
      : call.name === 'Bash' &&
        (host !== 'codex' || call.succeeded === true) &&
        typeof call.input['command'] === 'string' &&
        catPaths(call.input['command']).includes(file),
  );
}
/** Native Skill calls or exact SKILL.md reads establish selection independently of canaries. @internal */
export function skillLoaded(rows: readonly Row[], host: Host, skill: string): boolean {
  return toolCalls(rows, host).some((call) => {
    if (host === 'claude') {
      const name = call.input['skill'];
      return call.name === 'Skill' && typeof name === 'string' && name.split(':').at(-1) === skill;
    }
    return (
      call.name === 'Bash' &&
      call.succeeded === true &&
      typeof call.input['command'] === 'string' &&
      catPaths(call.input['command']).some(
        (path) =>
          path.endsWith(`/.agents/skills/${skill}/SKILL.md`) ||
          path === `.agents/skills/${skill}/SKILL.md`,
      )
    );
  });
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
