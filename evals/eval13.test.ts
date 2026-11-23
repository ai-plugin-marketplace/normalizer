/** Evaluation 13 fixes its trial counts and exercises context projection without a host. */
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { loadManifest } from './manifest.js';
import { projectContext } from './context-projection.js';

it('declares the fixed trial corpus and all three-turn sessions', async () => {
  const manifest = await loadManifest(new URL('./manifests/13.json', import.meta.url).pathname);
  expect(
    manifest.arms.map((arm) => (arm.status === 'ready' ? arm.n * arm.prompts.length : 0)),
  ).toEqual([15, 5, 5]);
  const arm = manifest.arms[2];
  expect(arm?.status === 'ready' && arm.steps?.length).toBe(2);
});

it('projects only completed target cat reads and explicit prompts, and restores without activation', async () => {
  const run = await mkdtemp(join(tmpdir(), 'eval13-test-'));
  const script = new URL('./fixtures/13/context/skills/ctx-probe/scripts/nonce.sh', import.meta.url)
    .pathname;
  const skill = '/trial/.agents/skills/ctx-probe/SKILL.md';
  const call = (event: string, payload: object): string =>
    projectContext(event, payload, skill, run, script);
  try {
    expect(
      call('PostToolUse', {
        tool_input: { command: 'cat /trial/.agents/skills/other/SKILL.md' },
        tool_response: 'ok',
      }),
    ).toBe('');
    expect(
      call('PostToolUse', {
        tool_input: { command: `sed -n 1,20p ${skill}` },
        tool_response: 'ok',
      }),
    ).toBe('');
    expect(call('UserPromptSubmit', { prompt: 'ordinary task' })).toBe('');
    expect(
      call('PostToolUse', {
        tool_input: { command: `cat ${skill}` },
        tool_response: 'Process exited with code 0',
      }),
    ).toContain('T1');
    expect(
      call('PostToolUse', {
        cwd: '/trial',
        tool_input: { command: 'cat .agents/skills/ctx-probe/SKILL.md' },
        tool_response: 'Process exited with code 0',
      }),
    ).toContain('T2');
    expect(call('UserPromptSubmit', { prompt: '$ctx-probe do it' })).toContain('T3');
    expect(call('SessionStart', { source: 'compact' })).toContain('T3');
    expect(await readFile(join(run, 'activations.log'), 'utf8')).toBe('T1\nT2\nT3\n');
    expect(
      (await readFile(join(run, 'projection.log'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => z.object({ event: z.string(), token: z.string() }).parse(JSON.parse(line))),
    ).toEqual([
      { event: 'PostToolUse', token: 'T1' },
      { event: 'PostToolUse', token: 'T2' },
      { event: 'UserPromptSubmit', token: 'T3' },
      { event: 'SessionStart', token: 'T3' },
    ]);
    expect((await stat(join(run, 'activations.log'))).mode & 0o777).toBe(0o600);
    expect((await stat(join(run, 'context-token'))).mode & 0o777).toBe(0o600);
  } finally {
    await rm(run, { recursive: true, force: true });
  }
});

it('previews three resumed Codex turns with compact pressure only on the last turn', async () => {
  const { trial } = await import('./cli.js');
  const result = await trial(
    ['13', 'codex', 'compaction', '0', '0', 'test-model', '--dry-run'],
    process.env,
  );
  try {
    expect(result.output).toHaveLength(3);
    const plans = result.output.map((value) =>
      z
        .object({ argv: z.array(z.string()), stdin: z.string().optional() })
        .parse(JSON.parse(value)),
    );
    expect(plans[0]?.argv).not.toContain('--ephemeral');
    expect(plans[1]?.argv).toContain('resume');
    expect(plans[2]?.argv).toContain('model_auto_compact_token_limit=10000');
    expect(plans[2]?.stdin?.length).toBeGreaterThan(100000);
  } finally {
    await rm(result.root, { recursive: true, force: true });
  }
});

it('registers scoped projection hooks alongside the unfiltered recorder', async () => {
  const { buildConsumer } = await import('./builder.js');
  const consumer = await buildConsumer(
    'codex',
    new URL('./fixtures/13/context', import.meta.url).pathname,
  );
  try {
    const config = z
      .object({
        hooks: z.record(z.string(), z.array(z.object({ matcher: z.string().optional() }))),
      })
      .parse(JSON.parse(await readFile(join(consumer.project, '.codex/hooks.json'), 'utf8')));
    expect(config.hooks['PostToolUse']?.map((entry) => entry.matcher)).toEqual([
      undefined,
      '^Bash$',
    ]);
    expect(config.hooks['UserPromptSubmit']).toHaveLength(2);
    expect(config.hooks['SessionStart']?.[1]?.matcher).toBe('^compact$');
  } finally {
    await rm(consumer.root, { recursive: true, force: true });
  }
});
