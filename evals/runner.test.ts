/** Exact launch contracts and offline refusal paths.
 * @see https://code.claude.com/docs/en/cli-reference.md
 * @see https://developers.openai.com/codex/noninteractive.md */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as transport from './transport.js';
import { buildConsumer } from './builder.js';
import { launchPlan, run, dryRun } from './runner.js';
import { reserveRun, readLimits } from './caps.js';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});
async function setup(host: 'claude' | 'codex') {
  const consumer = await buildConsumer(
    host,
    new URL('./fixtures/1/control', import.meta.url).pathname,
  );
  roots.push(consumer.root);
  const state = await mkdtemp(join(tmpdir(), 'eval-caps-'));
  roots.push(state);
  return {
    consumer,
    state,
    host,
    model: 'test-choice',
    prompt: 'Draft notes',
    limits: await readLimits(),
    dry: true,
  };
}
it('builds the complete Claude argv and only the permitted environment', async () => {
  const options = await setup('claude');
  const plan = launchPlan(options, {
    PATH: '/usr/bin',
    CLAUDE_CODE_OAUTH_TOKEN: 'secret',
    ANTHROPIC_API_KEY: 'unwanted',
    HOME: '/real',
    NODE_OPTIONS: 'unwanted',
  });
  expect(plan.argv).toEqual([
    '-p',
    'Draft notes',
    '--plugin-dir',
    options.consumer.plugin,
    '--setting-sources',
    'project',
    '--strict-mcp-config',
    '--settings',
    join(options.consumer.root, 'claude-settings.json'),
    '--permission-mode',
    'dontAsk',
    '--allowedTools',
    `Read(/${options.consumer.root}/**),Skill`,
    '--model',
    'test-choice',
    '--max-budget-usd',
    '0.5',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-hook-events',
  ]);
  expect(plan.env['HOME']).toBe(options.consumer.home);
  expect(plan.env['CLAUDE_CONFIG_DIR']).toBe(options.consumer.hostHome);
  expect(plan.env['ANTHROPIC_API_KEY']).toBeUndefined();
  expect(plan.env['NODE_OPTIONS']).toBeUndefined();
  expect(dryRun(plan)).not.toContain('secret');
  expect(dryRun(plan)).toContain('CLAUDE_CODE_OAUTH_TOKEN');
});
it('builds Codex API-only, ephemeral sandboxed argv with isolated trust', async () => {
  const options = await setup('codex');
  const plan = launchPlan(options, { CODEX_API_KEY: 'secret' });
  expect(plan.argv).toEqual([
    'exec',
    '--json',
    '--ephemeral',
    '-c',
    'default_permissions="eval-trial"',
    '--skip-git-repo-check',
    '--dangerously-bypass-hook-trust',
    '-C',
    options.consumer.project,
    '-c',
    `projects.${JSON.stringify(options.consumer.project)}.trust_level="trusted"`,
    '-c',
    'cli_auth_credentials_store="file"',
    '-m',
    'test-choice',
    'Draft notes',
  ]);
  expect(plan.env['CODEX_HOME']).toBe(options.consumer.hostHome);
  expect(plan.env['CLAUDE_CODE_OAUTH_TOKEN']).toBeUndefined();
});
it.each(['claude', 'codex'] as const)(
  'refuses %s without credentials before reserving a run',
  async (host) => {
    const options = await setup(host);
    await expect(run({ ...options, dry: false }, {})).rejects.toThrow(/credential/);
    await expect(readFile(join(options.state, 'counts.json'))).rejects.toThrow();
  },
);
it('dry-run requires no credentials and never reserves or spawns', async () => {
  const options = await setup('codex');
  const output = await run(options, {});
  expect(output).toContain('CODEX_API_KEY');
  await expect(readFile(join(options.state, 'counts.json'))).rejects.toThrow();
});
it('persists caps across calls, refusing at the limit including concurrent reservations', async () => {
  const options = await setup('codex');
  await reserveRun(options.state, 'codex', 1);
  await expect(reserveRun(options.state, 'codex', 1)).rejects.toThrow(/cap/);
  expect(JSON.parse(await readFile(join(options.state, 'counts.json'), 'utf8'))).toEqual({
    claude: 0,
    codex: 1,
  });
});
it('counts both hosts independently and refuses corrupt ledgers', async () => {
  const options = await setup('codex');
  await reserveRun(options.state, 'codex', 1);
  await reserveRun(options.state, 'claude', 1);
  await expect(reserveRun(options.state, 'claude', 1)).rejects.toThrow(/cap/);
});
it('loads the approved caps and runtime ceilings from a single config', async () => {
  expect(await readLimits()).toEqual({
    claude: { cap: 130, timeoutMs: 600000, budgetUsd: 0.5 },
    codex: { cap: 160, timeoutMs: 600000 },
  });
});
it('refuses a live invocation at the cap before probing or spawning the host', async () => {
  const options = await setup('codex');
  await reserveRun(options.state, 'codex', 1);
  await expect(
    run(
      {
        ...options,
        dry: false,
        limits: { ...options.limits, codex: { ...options.limits.codex, cap: 1 } },
      },
      { CODEX_API_KEY: 'test-only', EVALS_LIVE: '1', PATH: '/no-host-binaries' },
    ),
  ).rejects.toThrow(/cap/);
});
it('rejects a corrupt ledger rather than resetting its count', async () => {
  const options = await setup('codex');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(options.state, 'counts.json'), '{"codex":-1}');
  await expect(reserveRun(options.state, 'codex', 160)).rejects.toThrow();
  expect(await readFile(join(options.state, 'counts.json'), 'utf8')).toBe('{"codex":-1}');
});
it('allows at most one competing reservation when one slot remains', async () => {
  const options = await setup('codex');
  const outcomes = await Promise.allSettled([
    reserveRun(options.state, 'codex', 1),
    reserveRun(options.state, 'codex', 1),
  ]);
  expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
  expect(JSON.parse(await readFile(join(options.state, 'counts.json'), 'utf8'))).toEqual({
    codex: 1,
    claude: 0,
  });
});
it('redacts credentials even when a dry-run argument contains one', async () => {
  const options = await setup('codex');
  const output = await run(
    { ...options, prompt: 'Do not print test-only-secret' },
    { CODEX_API_KEY: 'test-only-secret' },
  );
  expect(output).not.toContain('test-only-secret');
  expect(output).toContain('[REDACTED]');
});

it.each(['claude', 'codex'] as const)(
  'refuses credential-present %s execution without EVALS_LIVE before transport or reservation',
  async (host) => {
    const options = await setup(host);
    const spy = vi
      .spyOn(transport, 'executeProcess')
      .mockRejectedValue(new Error('Transport forbidden in offline guard test'));
    const env = {
      [host === 'claude' ? 'CLAUDE_CODE_OAUTH_TOKEN' : 'CODEX_API_KEY']:
        'synthetic-test-credential',
    };
    const failure: unknown = await run({ ...options, dry: false }, env).catch(
      (error: unknown) => error,
    );
    expect(spy).not.toHaveBeenCalled();
    await expect(readFile(join(options.state, 'counts.json'))).rejects.toThrow();
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({ message: 'Executable runs require EVALS_LIVE=1' });
  },
);
