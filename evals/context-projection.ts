/** Project the trial's dynamic token only for its narrowly defined activation signals. */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isRow } from './assertions.js';
import { isEntrypoint } from './entrypoint.js';

/** Linked mentions select by path; plain mentions select by complete name. */
function mentionsSkill(text: string, skill: string, cwd: unknown): boolean {
  const links = /\[\$[\w:-]+\]\s*\(([^)]+)\)/g;
  for (const match of text.matchAll(links)) {
    const path = (match[1] ?? '').trim().replace(/^skill:\/\//, '');
    if (
      path &&
      (path.startsWith('/') ? resolve(path) : typeof cwd === 'string' ? resolve(cwd, path) : '') ===
        skill
    )
      return true;
  }
  return /\$ctx-probe(?![\w:-])/.test(text.replace(links, ' '));
}

/** Project context for the experiment's narrow skill-read and explicit-mention signals. @internal */
export function projectContext(
  event: string,
  input: unknown,
  skill: string,
  run: string,
  script: string,
): string {
  if (!isRow(input)) {
    return '';
  }
  const command = isRow(input['tool_input']) ? input['tool_input']['command'] : undefined;
  const response = input['tool_response'];
  // Relative operands are anchored in the hook's reported working directory.
  const words =
    typeof command === 'string'
      ? /^(?:cat|\/bin\/cat) (?:-- )?(?:'([^']+)'|"([^"$`]+)"|([^\s;&|<>$`]+))$/.exec(command)
      : null;
  const path = words?.[1] ?? words?.[2] ?? words?.[3];
  const resolved =
    path &&
    (path.startsWith('/')
      ? resolve(path)
      : typeof input['cwd'] === 'string'
        ? resolve(input['cwd'], path)
        : undefined);
  const read =
    event === 'PostToolUse' &&
    input['tool_name'] === 'Bash' &&
    resolved === skill &&
    typeof response === 'string' &&
    // The skill's frontmatter distinguishes its content from failed reads and other files.
    response.startsWith('---\nname: ctx-probe\n');
  const prompt =
    event === 'UserPromptSubmit' &&
    typeof input['prompt'] === 'string' &&
    mentionsSkill(input['prompt'], skill, input['cwd']);
  let token: string;
  if (read || prompt) {
    token = execFileSync('/bin/sh', [script], { encoding: 'utf8', env: { RUN: run } }).trim();
  } else if (event === 'SessionStart' && input['source'] === 'compact') {
    try {
      token = readFileSync(join(run, 'context-token'), 'utf8').trim();
    } catch {
      return '';
    }
  } else {
    return '';
  }
  // Record the projection separately from the general hook observer for turn-level correlation.
  const invocationId = process.env['EVAL_INVOCATION_ID'];
  appendFileSync(
    join(run, 'projection.log'),
    `${JSON.stringify({ event, token, ...(invocationId ? { invocationId } : {}) })}\n`,
    { mode: 0o600 },
  );
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: `The current token is ${token}.`,
    },
  });
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    input += String(chunk);
  }
  const [event, skill, script] = process.argv.slice(2);
  const run = process.env['RUN'];
  if (!event || !skill || !script || !run) {
    throw new Error('Missing projection configuration');
  }
  process.stdout.write(projectContext(event, JSON.parse(input), skill, run, script));
}
