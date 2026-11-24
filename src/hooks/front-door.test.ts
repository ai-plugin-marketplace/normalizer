/** Subprocess tests of the actual sh front door, from unified-model sections 6.2, 6.4 and 6.7.
 * @see https://code.claude.com/docs/en/hooks.md#pretooluse
 * @see https://learn.chatgpt.com/docs/hooks.md#pretooluse
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { PortableHook } from './declaration.js';
import { renderFrontDoor } from './front-door.js';

const hasJq = spawnSync('jq', ['--version']).status === 0;
let root: string;
const hook = (id: string, powers: string[], tools = ['shell']): PortableHook => ({
  id, moment: 'before-tool', handler: `handlers/${id}`, powers, tools, timeout: 1,
});
function handler(id: string, body: string): void {
  fs.writeFileSync(path.join(root, 'handlers', id), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}
function run(hooks: PortableHook[], host: 'claude-code' | 'codex', moment = 'before-tool', limit?: number) {
  const config = { [host]: { hooks, ...(limit === undefined ? {} : { limits: { [moment]: limit } }) } };
  const script = path.join(root, 'hooks/front-door');
  fs.writeFileSync(script, renderFrontDoor(config));
  const input = { session_id: 's-1', cwd: '/workspace', tool_name: 'Bash', tool_input: { command: 'echo hi' } };
  return spawnSync('sh', [script, host, moment], { input: JSON.stringify(input), encoding: 'utf8', timeout: 5000 });
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'front-door-'));
  fs.mkdirSync(path.join(root, 'hooks'));
  fs.mkdirSync(path.join(root, 'handlers'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe.skipIf(!hasJq)('front door (requires jq)', () => {
  it.each(['claude-code', 'codex'] as const)('passes a canonical event to %s handlers and combines context in declaration order', (host) => {
    handler('first', `read event\nprintf '%s' "$event" > '${path.join(root, 'event.json')}'\nsleep 0.2\nprintf '%s' '{"context":"First"}'`);
    handler('second', `printf '%s' '{"context":"Second"}'`);
    const result = run([hook('first', ['add-context']), hook('second', ['add-context'])], host);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: 'First\n\nSecond' } });
    expect(JSON.parse(fs.readFileSync(path.join(root, 'event.json'), 'utf8'))).toEqual({ version: 1, host, moment: 'before-tool', session: 's-1', cwd: '/workspace', tool: 'shell', nativeTool: 'Bash', input: { command: 'echo hi' } });
  });
  it('combines a block with other answers and discards no accepted context', () => {
    handler('first', `printf '%s' '{"decision":"block","reason":"No"}'`);
    handler('second', `printf '%s' '{"context":"Notes"}'`);
    const result = run([hook('first', ['block']), hook('second', ['add-context'])], 'claude-code');
    expect(JSON.parse(result.stdout)).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'No', additionalContext: 'Notes' } });
  });
  it.each([
    ['nonzero exit', 'exit 3'], ['invalid JSON', "printf 'not json'"],
    ['wrong type', `printf '%s' '{"decision":true}'`], ['unrequested power', `printf '%s' '{"decision":"block","context":"bad"}'`],
    ['timeout', 'sleep 3'],
  ])('blocks a failed protective handler: %s', (_label, body) => {
    handler('guard', body);
    const result = run([hook('guard', ['block'])], 'claude-code');
    expect(JSON.parse(result.stdout)).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    expect(result.stderr).toContain('guard');
  });
  it('truncates the joined Unicode context including its marker', () => {
    handler('first', `printf '%s' '{"context":"😀abcdefghijklmnopqrstuvwxyz"}'`);
    const result = run([hook('first', ['add-context'])], 'claude-code', 'before-tool', 22);
    const parsed: { hookSpecificOutput: { additionalContext: string } } = JSON.parse(result.stdout);
    expect(Array.from(parsed.hookSpecificOutput.additionalContext)).toHaveLength(22);
    expect(parsed.hookSpecificOutput.additionalContext).toBe('😀a\n[context truncated]');
  });
});
if (!hasJq) console.warn('Skipping front-door subprocess tests: jq is not installed.');
