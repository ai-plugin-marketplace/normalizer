/** Recorder preserves event payloads without granting hook powers.
 * @see https://code.claude.com/docs/en/hooks.md
 * @see https://developers.openai.com/codex/hooks.md */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { afterEach, expect, it } from 'vitest';
import { record } from './recorder.js';
import { hookConfig, hostEvents } from './hooks.js';
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});
it('appends one JSON record for each call and preserves non-JSON stdin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'eval-recorder-'));
  roots.push(root);
  const file = join(root, 'hooks.jsonl');
  await record(file, 'PreToolUse', '{"tool_name":"Bash"}');
  await record(file, 'PostToolUse', 'invalid\ninput');
  const rows = (await readFile(file, 'utf8'))
    .trim()
    .split('\n')
    .map((row) => JSON.parse(row) as { event: string; ts: string; stdin: string });
  expect(rows.map((row) => row.event)).toEqual(['PreToolUse', 'PostToolUse']);
  expect(rows[1]?.stdin).toBe('invalid\ninput');
  expect(Number.isNaN(Date.parse(rows[0]?.ts ?? ''))).toBe(false);
});
it.each(['claude', 'codex'] as const)(
  'registers each documented %s event without a matcher that filters events',
  (host) => {
    const config = hookConfig(host, '/runtime/recorder.js', '/run with space/hooks.jsonl');
    expect(Object.keys(config.hooks)).toEqual(hostEvents[host]);
    for (const groups of Object.values(config.hooks)) {
      expect(groups[0]?.matcher).toBeUndefined();
      expect(groups[0]?.hooks[0]?.command).toContain('recorder.js');
    }
  },
);
it('rejects missing event identity', async () => {
  await expect(record('/tmp/unused', '', '{}')).rejects.toThrow(/event/);
});

it('runs the registered command with literal paths and never persists its credential', async () => {
  const root = await mkdtemp(join(tmpdir(), "eval-recorder-'quoted-"));
  roots.push(root);
  const recorder = join(root, 'record script.mjs');
  const log = join(root, 'hook events.jsonl');
  const source = await readFile(new URL('./recorder.ts', import.meta.url), 'utf8');
  await writeFile(
    recorder,
    transpileModule(source, {
      compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022 },
    }).outputText,
  );
  const entrypoint = await readFile(new URL('./entrypoint.ts', import.meta.url), 'utf8');
  await writeFile(
    join(root, 'entrypoint.js'),
    transpileModule(entrypoint, {
      compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022 },
    }).outputText,
  );
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  const command = hookConfig('codex', recorder, log).hooks['PostToolUse']?.[0]?.hooks[0]?.command;
  if (!command) {
    throw new Error('Missing command registration');
  }
  const result = spawnSync('/bin/sh', ['-c', command], {
    encoding: 'utf8',
    input: '{"tool_response":"recorder-test-secret"}',
    env: { HOME: root, PATH: '/usr/bin:/bin', CODEX_API_KEY: 'recorder-test-secret' },
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe('');
  const text = await readFile(log, 'utf8');
  expect(text).not.toContain('recorder-test-secret');
  expect(JSON.parse(text)).toMatchObject({
    event: 'PostToolUse',
    stdin: '{"tool_response":"[REDACTED]"}',
  });
});
