/** Exact launch contracts and offline refusal paths.
 * @see https://code.claude.com/docs/en/cli-reference.md
 * @see https://developers.openai.com/codex/noninteractive.md */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as transport from './transport.js';
import { isRow } from './assertions.js';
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

/** Synthetic transport outcomes exercise persisted failures without starting either host. */
async function simulate(
  host: 'claude' | 'codex',
  stdout: string,
  stderr = '',
  hooks: string | null = '{"event":"SessionStart","ts":"2026-01-01T00:00:00Z","stdin":"{}"}\n',
  onInvocation?: (runDir: string) => Promise<void>,
) {
  const options = await setup(host);
  vi.spyOn(transport, 'executeProcess').mockImplementation(async (_binary, argv) => {
    if (argv[0] !== '--version') {
      if (hooks !== null) {
        await writeFile(join(options.consumer.runDir, 'hooks.jsonl'), hooks);
      }
      await onInvocation?.(options.consumer.runDir);
    }
    return {
      stdout: argv[0] === '--version' ? 'test-version' : stdout,
      stderr,
      exitCode: 0,
      timedOut: false,
      outputLimit: false,
    };
  });
  const env = {
    EVALS_LIVE: '1',
    [host === 'claude' ? 'CLAUDE_CODE_OAUTH_TOKEN' : 'CODEX_API_KEY']: 'synthetic-test-credential',
  };
  return { options: { ...options, dry: false }, env };
}
/** Both result and failure artifacts must agree when a nominally completed host run is rejected. */
async function expectFailure(options: Awaited<ReturnType<typeof setup>>, reason: RegExp) {
  const dir = join(options.consumer.runDir, 'turn-0');
  const failure: unknown = JSON.parse(await readFile(join(dir, 'failure.json'), 'utf8'));
  const result: unknown = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'));
  if (!isRow(failure) || !isRow(result)) {
    throw new Error('Missing failure artifacts');
  }
  expect(failure['error']).toMatch(reason);
  expect(result['failed']).toBe(true);
  expect(result['failureReason']).toMatch(reason);
}
it('rejects ignored Claude permission entries even after a successful host result', async () => {
  const { options, env } = await simulate(
    'claude',
    '{"type":"result","is_error":false}',
    'Ignoring 3 permissions.allow entries from .claude/settings.json: this workspace has not been trusted.',
  );
  await expect(run(options, env)).rejects.toThrow();
  await expectFailure(options, /ignored.*permission/i);
});
it.each([null, '', '\n  \n', '{"unrelated":"row"}\n'])(
  'rejects missing, empty or non-recorder evidence (%s) after a completed Codex turn',
  async (hooks) => {
    const { options, env } = await simulate('codex', '{"type":"turn.completed"}', '', hooks);
    await expect(run(options, env)).rejects.toThrow();
    await expectFailure(options, /recorder.*missing or empty/i);
  },
);
it('does not reuse prior-turn hook evidence', async () => {
  const { options, env } = await simulate('codex', '{"type":"turn.completed"}');
  await writeFile(
    join(options.consumer.runDir, 'hooks.jsonl'),
    '{"event":"SessionStart","ts":"2026-01-01T00:00:00Z","stdin":"{}"}\n',
  );
  await expect(run(options, env)).rejects.toThrow();
  await expectFailure(options, /recorder.*missing or empty/i);
});
it('accepts a completed Codex turn with new recorder evidence', async () => {
  const { options, env } = await simulate(
    'codex',
    '{"type":"thread.started","thread_id":"one"}\n{"type":"turn.completed"}',
  );
  await expect(run(options, env)).resolves.toBe('one');
});
it.each([
  {
    type: 'result',
    is_error: true,
    terminal_reason: 'api_error',
    api_error_status: 401,
    api_error_type: 'authentication_error',
    result: 'Failed to authenticate. synthetic-test-credential',
  },
  {
    type: 'assistant',
    is_api_error_message: true,
    api_error_status: 403,
    api_error_type: 'permission_error',
    error: 'API access denied',
  },
])('preserves Claude API error details as the failure reason', async (row) => {
  const { options, env } = await simulate('claude', JSON.stringify(row));
  await expect(run(options, env)).rejects.toThrow();
  await expectFailure(options, /API.*(401.*authentication_error|403.*permission_error)/);
  expect(
    await readFile(join(options.consumer.runDir, 'turn-0/failure.json'), 'utf8'),
  ).not.toContain('synthetic-test-credential');
});
it('rejects an MCP approval denial even when the turn completes and hooks were recorded', async () => {
  const rows = [
    {
      type: 'item.completed',
      item: {
        type: 'mcp_tool_call',
        server: 'failure',
        tool: 'always_error',
        status: 'failed',
        result: null,
        error: { message: 'MCP tool call requires approval, but approval policy is never' },
      },
    },
    { type: 'turn.completed' },
  ];
  const { options, env } = await simulate(
    'codex',
    rows.map((row) => JSON.stringify(row)).join('\n'),
  );
  await expect(run({ ...options, requireMcpFailure: true }, env)).rejects.toThrow();
  await expectFailure(options, /MCP.*never executed/i);
});
it('accepts an MCP failure only with a fixture execution receipt', async () => {
  const { options, env } = await simulate(
    'codex',
    '{"type":"turn.completed"}',
    '',
    undefined,
    async (runDir) => {
      const { respond } = await import('./mcp-error.js');
      expect(
        await respond(
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'always_error', arguments: {} },
          },
          join(runDir, 'mcp-calls.jsonl'),
        ),
      ).toMatchObject({ result: { isError: true } });
    },
  );
  await expect(run({ ...options, requireMcpFailure: true }, env)).resolves.toBe('');
});

it.each([
  '',
  '{"event":"tools/list","stdin":"{}"}\n',
  '{"event":"always_error","stdin":"{\\"id\\":1,\\"method\\":\\"tools/list\\"}"}\n',
])('rejects MCP evidence without a fixture tool execution', async (receipt) => {
  const { options, env } = await simulate(
    'codex',
    '{"type":"turn.completed"}',
    '',
    undefined,
    async (runDir) => {
      await writeFile(join(runDir, 'mcp-calls.jsonl'), receipt);
    },
  );
  await expect(run({ ...options, requireMcpFailure: true }, env)).rejects.toThrow();
  await expectFailure(options, /MCP.*never executed/i);
});
it('does not reuse a prior MCP fixture receipt', async () => {
  const { options, env } = await simulate('codex', '{"type":"turn.completed"}');
  const { respond } = await import('./mcp-error.js');
  await respond(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'always_error' } },
    join(options.consumer.runDir, 'mcp-calls.jsonl'),
  );
  await expect(run({ ...options, requireMcpFailure: true }, env)).rejects.toThrow();
  await expectFailure(options, /MCP.*never executed/i);
});

it('preserves a Claude API error when recorder evidence is corrupt', async () => {
  const { options, env } = await simulate(
    'claude',
    JSON.stringify({
      type: 'result',
      is_error: true,
      terminal_reason: 'api_error',
      api_error_status: 401,
      api_error_type: 'authentication_error',
      result: 'Failed to authenticate',
    }),
    '',
    '{invalid-json',
  );
  await expect(run(options, env)).rejects.toThrow();
  await expectFailure(options, /API.*401.*authentication_error/);
});
