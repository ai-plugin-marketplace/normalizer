/** Exact launch contracts and offline refusal paths.
 * @see https://code.claude.com/docs/en/cli-reference.md
 * @see https://developers.openai.com/codex/noninteractive.md */
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as transport from './transport.js';
import { record } from './recorder.js';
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
  roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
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
    codex: { cap: 200, timeoutMs: 600000 },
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
  await expect(reserveRun(options.state, 'codex', 200)).rejects.toThrow();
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
  hooks: string | null | ((env: NodeJS.ProcessEnv, cwd: string) => string) = (env, cwd) =>
    JSON.stringify({
      event: 'SessionStart',
      ts: new Date().toISOString(),
      invocationId: env['EVAL_INVOCATION_ID'],
      stdin: JSON.stringify({ cwd }),
    }) + '\n',
  onInvocation?: (runDir: string, env: NodeJS.ProcessEnv) => Promise<void>,
) {
  const options = await setup(host);
  vi.spyOn(transport, 'executeProcess').mockImplementation(async (_binary, argv, plan) => {
    if (argv[0] !== '--version') {
      if (hooks !== null) {
        await appendFile(
          join(options.consumer.runDir, 'hooks.jsonl'),
          typeof hooks === 'function' ? hooks(plan.env, plan.cwd) : hooks,
        );
      }
      await onInvocation?.(options.consumer.runDir, plan.env);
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
    await expectFailure(options, /recorder.*(missing or empty|does not belong)/i);
  },
);
it('does not reuse prior-turn hook evidence', async () => {
  const { options, env } = await simulate('codex', '{"type":"turn.completed"}', '', null);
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
    fixtureFailureTranscript(),
    '',
    undefined,
    async (runDir, env) => {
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
          env['EVAL_INVOCATION_ID'],
        ),
      ).toMatchObject({ result: { isError: true } });
    },
  );
  await expect(run({ ...options, requireMcpFailure: true }, env)).resolves.toBe('current');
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
  await expectFailure(options, /MCP.*(never executed|does not belong)/i);
});
it('does not reuse a prior MCP fixture receipt', async () => {
  const { options, env } = await simulate('codex', '{"type":"turn.completed"}');
  const { respond } = await import('./mcp-error.js');
  await respond(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'always_error' } },
    join(options.consumer.runDir, 'mcp-calls.jsonl'),
    'prior-invocation',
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

/** The stdio RPC id is independent of the host's item id; the fixture has one fixed tool result. */
function fixtureFailureTranscript(
  server = 'failure',
  tool = 'always_error',
  text = 'CANARY_MCP_ERROR: intentional tool failure',
): string {
  return [
    { type: 'thread.started', thread_id: 'current' },
    {
      type: 'item.completed',
      item: {
        id: 'item-current',
        type: 'mcp_tool_call',
        server,
        tool,
        status: 'failed',
        result: { content: [{ type: 'text', text }] },
        error: null,
      },
    },
    { type: 'turn.completed' },
  ]
    .map((row) => JSON.stringify(row))
    .join('\n');
}

it.each([
  { kind: 'foreign invocation marker', marker: 'foreign', timestamp: 'current', payload: {} },
  { kind: 'replayed timestamp', marker: 'current', timestamp: '2020-01-01T00:00:00Z', payload: {} },
  {
    kind: 'foreign session',
    marker: 'current',
    timestamp: 'current',
    payload: { session_id: 'foreign', model: 'foreign-model' },
  },
  {
    kind: 'foreign workspace',
    marker: 'current',
    timestamp: 'current',
    payload: { cwd: '/other/project', model: 'foreign-model' },
  },
])(
  'rejects a $kind hook row appended after the invocation snapshot',
  async ({ marker, timestamp, payload }) => {
    const { options, env } = await simulate(
      'codex',
      '{"type":"thread.started","thread_id":"current"}\n{"type":"turn.completed"}',
      '',
      (env, cwd) =>
        JSON.stringify({
          event: 'SessionStart',
          invocationId: marker === 'current' ? env['EVAL_INVOCATION_ID'] : marker,
          ts: timestamp === 'current' ? new Date().toISOString() : timestamp,
          stdin: JSON.stringify({ cwd, ...payload }),
        }) + '\n',
    );
    await expect(run(options, env)).rejects.toThrow();
    await expectFailure(options, /recorder.*invocation/i);
    const result: unknown = JSON.parse(
      await readFile(join(options.consumer.runDir, 'turn-0/result.json'), 'utf8'),
    );
    expect(result).toMatchObject({ modelId: 'test-choice', modelIdSource: 'requested' });
  },
);

it('accepts current-session hooks and uses only their provenance', async () => {
  const { options, env } = await simulate(
    'codex',
    '{"type":"thread.started","thread_id":"current"}\n{"type":"turn.completed"}',
    '',
    (env, cwd) =>
      JSON.stringify({
        event: 'SessionStart',
        invocationId: env['EVAL_INVOCATION_ID'],
        ts: new Date().toISOString(),
        stdin: JSON.stringify({ session_id: 'current', cwd, model: 'current-model' }),
      }) + '\n',
  );
  await expect(run(options, env)).resolves.toBe('current');
  const result: unknown = JSON.parse(
    await readFile(join(options.consumer.runDir, 'turn-0/result.json'), 'utf8'),
  );
  expect(result).toMatchObject({ modelId: 'current-model', modelIdSource: 'host' });
});

it('rejects a hook workspace inconsistent with the transcript', async () => {
  const { options, env } = await simulate(
    'claude',
    '{"type":"system","subtype":"init","session_id":"current","cwd":"/other/project"}\n{"type":"result","is_error":false}',
  );
  await expect(run(options, env)).rejects.toThrow();
  await expectFailure(options, /recorder.*invocation/i);
});

it.each([
  { kind: 'foreign invocation', marker: 'foreign', timestamp: 'current' },
  { kind: 'replayed timestamp', marker: 'current', timestamp: '2020-01-01T00:00:00Z' },
])('rejects a $kind MCP receipt appended after the snapshot', async ({ marker, timestamp }) => {
  const { options, env } = await simulate(
    'codex',
    fixtureFailureTranscript(),
    '',
    undefined,
    async (runDir, env) => {
      await appendFile(
        join(runDir, 'mcp-calls.jsonl'),
        JSON.stringify({
          tool: 'always_error',
          requestId: 2,
          invocationId: marker === 'current' ? env['EVAL_INVOCATION_ID'] : marker,
          ts: timestamp === 'current' ? new Date().toISOString() : timestamp,
        }) + '\n',
      );
    },
  );
  await expect(run({ ...options, requireMcpFailure: true }, env)).rejects.toThrow();
  await expectFailure(options, /MCP.*invocation/i);
});

it.each([
  {
    kind: 'no fixture call',
    transcript: '{"type":"thread.started","thread_id":"current"}\n{"type":"turn.completed"}',
  },
  { kind: 'another server', transcript: fixtureFailureTranscript('other') },
  { kind: 'another tool', transcript: fixtureFailureTranscript('failure', 'other') },
  {
    kind: 'an approval denial',
    transcript: fixtureFailureTranscript(
      'failure',
      'always_error',
      'MCP tool call requires approval, but approval policy is never',
    ),
  },
])('rejects a receipt paired with $kind in the transcript', async ({ transcript }) => {
  const { options, env } = await simulate(
    'codex',
    transcript,
    '',
    undefined,
    async (runDir, env) => {
      await record(join(runDir, 'mcp-calls.jsonl'), {
        tool: 'always_error',
        requestId: 2,
        invocationId: env['EVAL_INVOCATION_ID'] ?? '',
      });
    },
  );
  await expect(run({ ...options, requireMcpFailure: true }, env)).rejects.toThrow();
  await expectFailure(options, /MCP.*transcript/i);
});

it('rejects replayed hook bytes appended by a prior turn after the new snapshot', async () => {
  let previous = '';
  const { options, env } = await simulate(
    'codex',
    '{"type":"thread.started","thread_id":"current"}\n{"type":"turn.completed"}',
    '',
    null,
    async (runDir, env) => {
      const file = join(runDir, 'hooks.jsonl');
      if (previous) {
        await appendFile(file, previous);
      } else {
        await record(file, {
          event: 'SessionStart',
          stdin: '{"session_id":"current"}',
          invocationId: env['EVAL_INVOCATION_ID'] ?? '',
        });
        previous = await readFile(file, 'utf8');
      }
    },
  );
  await expect(run(options, env)).resolves.toBe('current');
  await expect(run({ ...options, turn: 1 }, env)).rejects.toThrow(/recorder.*invocation/i);
});

it('rejects replayed MCP bytes appended by a prior turn after the new snapshot', async () => {
  let previous = '';
  const { options, env } = await simulate(
    'codex',
    fixtureFailureTranscript(),
    '',
    undefined,
    async (runDir, env) => {
      const file = join(runDir, 'mcp-calls.jsonl');
      if (previous) {
        await appendFile(file, previous);
      } else {
        await record(file, {
          tool: 'always_error',
          requestId: 2,
          invocationId: env['EVAL_INVOCATION_ID'] ?? '',
        });
        previous = await readFile(file, 'utf8');
      }
    },
  );
  await expect(run({ ...options, requireMcpFailure: true }, env)).resolves.toBe('current');
  await expect(run({ ...options, requireMcpFailure: true, turn: 1 }, env)).rejects.toThrow(
    /MCP.*invocation/i,
  );
});

it('preserves redacted displayed text from an assistant-only API error', async () => {
  // Assistant error codes are identifiers; the displayed explanation lives in message.content.
  const { options, env } = await simulate(
    'claude',
    JSON.stringify({
      type: 'assistant',
      is_api_error_message: true,
      api_error_status: 401,
      api_error_type: 'authentication_error',
      error: 'authentication_failed',
      message: {
        content: [
          {
            type: 'text',
            text: 'Failed to authenticate. API Error: 401 OAuth access token is invalid. Rejected synthetic-test-credential.',
          },
        ],
      },
    }),
  );
  const error: unknown = await run(options, env).catch((value: unknown) => value);
  if (!(error instanceof Error)) {
    throw new Error('Expected an invocation failure');
  }
  expect(error.message).toContain('OAuth access token is invalid');
  expect(error.message).not.toContain('synthetic-test-credential');
  expect(error.message).toContain('[REDACTED]');
  await expectFailure(options, /OAuth access token is invalid/);
  for (const file of ['result.json', 'failure.json', 'transcript.jsonl']) {
    const text = await readFile(join(options.consumer.runDir, 'turn-0', file), 'utf8');
    expect(text).not.toContain('synthetic-test-credential');
    expect(text).toContain('OAuth access token is invalid');
  }
});

it('accepts new observations on a resumed turn with a fresh invocation marker', async () => {
  const { options, env } = await simulate(
    'claude',
    '{"type":"system","subtype":"init","session_id":"current"}\n{"type":"result","is_error":false}',
  );
  await expect(run(options, env)).resolves.toBe('current');
  await expect(run({ ...options, turn: 1, resume: 'current' }, env)).resolves.toBe('current');
  const first: unknown = JSON.parse(
    await readFile(join(options.consumer.runDir, 'turn-0/result.json'), 'utf8'),
  );
  const second: unknown = JSON.parse(
    await readFile(join(options.consumer.runDir, 'turn-1/result.json'), 'utf8'),
  );
  if (!isRow(first) || !isRow(second)) {
    throw new Error('Missing invocation results');
  }
  expect(typeof first['invocationId']).toBe('string');
  expect(typeof second['invocationId']).toBe('string');
  expect(first['invocationId']).not.toBe(second['invocationId']);
});

/** The context experiment requires a single completed auto-compaction, not merely any hook. */
it.each([
  { events: [], count: 1, accepted: false },
  { events: ['PreCompact', 'PostCompact'], count: 1, accepted: true },
  { events: ['PreCompact'], count: 1, accepted: false },
  { events: ['PostCompact', 'PreCompact'], count: 1, accepted: false },
  { events: ['PreCompact', 'PostCompact', 'PreCompact', 'PostCompact'], count: 1, accepted: false },
  { events: ['PreCompact', 'PostCompact'], count: 0, accepted: false },
  { events: [], count: 0, accepted: true },
])(
  'enforces auto-compaction count and order: $events / $count',
  async ({ events, count, accepted }) => {
    const { options, env } = await simulate(
      'claude',
      '{"type":"result","is_error":false}',
      '',
      (env, cwd) =>
        ['SessionStart', ...events]
          .map((event) =>
            JSON.stringify({
              event,
              invocationId: env['EVAL_INVOCATION_ID'],
              ts: new Date().toISOString(),
              stdin: JSON.stringify({ cwd, trigger: 'auto' }),
            }),
          )
          .join('\n') + '\n',
    );
    const outcome = run({ ...options, compaction: { trigger: 'auto', count } }, env);
    if (accepted) {
      await expect(outcome).resolves.toBe('');
    } else {
      await expect(outcome).rejects.toThrow(/compaction/i);
      await expectFailure(options, /compaction/i);
    }
  },
);
it.each(['manual', undefined])(
  'rejects a compaction with trigger %s in the auto arm',
  async (trigger) => {
    const { options, env } = await simulate(
      'claude',
      '{"type":"result","is_error":false}',
      '',
      (env, cwd) =>
        ['PreCompact', 'PostCompact']
          .map((event) =>
            JSON.stringify({
              event,
              invocationId: env['EVAL_INVOCATION_ID'],
              ts: new Date().toISOString(),
              stdin: JSON.stringify({ cwd, trigger }),
            }),
          )
          .join('\n') + '\n',
    );
    await expect(
      run({ ...options, compaction: { trigger: 'auto', count: 1 } }, env),
    ).rejects.toThrow(/compaction/i);
  },
);
it('requires successful dynamic-context activation before a compaction experiment', async () => {
  const { options, env } = await simulate('claude', '{"type":"result","is_error":false}');
  await expect(run({ ...options, requireDynamicActivation: true }, env)).rejects.toThrow(
    /activation/i,
  );
});

/** Version checks are configuration probes; only attempted conversation launches consume a slot. */
it('reserves exactly two Codex slots for two invocations, including version probes', async () => {
  const { options, env } = await simulate('codex', '{"type":"turn.completed"}');
  await writeFile(join(options.state, 'counts.json'), '{"claude":3,"codex":2}');
  await run(options, env);
  await run({ ...options, turn: 1 }, env);
  expect(JSON.parse(await readFile(join(options.state, 'counts.json'), 'utf8'))).toEqual({
    claude: 3,
    codex: 4,
  });
  const calls = vi.mocked(transport.executeProcess).mock.calls;
  expect(calls.filter(([, argv]) => argv[0] === '--version')).toHaveLength(2);
  expect(calls.filter(([, argv]) => argv[0] === 'exec')).toHaveLength(2);
});

it('scopes the documented compact window and tool-free context turn to explicit launch options', async () => {
  const options = await setup('claude');
  const pressure = launchPlan(
    { ...options, autoCompactPercent: 50, autoCompactWindow: 100000, contextOnly: true },
    {},
  );
  expect(pressure.env['CLAUDE_AUTOCOMPACT_PCT_OVERRIDE']).toBe('50');
  expect(pressure.env['CLAUDE_CODE_AUTO_COMPACT_WINDOW']).toBe('100000');
  expect(pressure.argv.slice(-2)).toEqual(['--tools', '']);
  const question = launchPlan({ ...options, resume: 'current' }, pressure.env);
  expect(question.env['CLAUDE_AUTOCOMPACT_PCT_OVERRIDE']).toBeUndefined();
  expect(question.env['CLAUDE_CODE_AUTO_COMPACT_WINDOW']).toBeUndefined();
  expect(question.argv).not.toContain('--tools');
});
it('counts a failed Codex version probe exactly once and retains its failed-start result', async () => {
  const { options, env } = await simulate('codex', '{"type":"turn.completed"}');
  vi.mocked(transport.executeProcess).mockRejectedValue(new Error('Synthetic start failure'));
  await expect(run(options, env)).rejects.toThrow(/start failure/);
  expect(JSON.parse(await readFile(join(options.state, 'counts.json'), 'utf8'))).toEqual({
    claude: 0,
    codex: 1,
  });
  expect(
    JSON.parse(await readFile(join(options.consumer.runDir, 'turn-0/result.json'), 'utf8')),
  ).toMatchObject({ completed: false, failed: true });
  expect(
    JSON.parse(await readFile(join(options.consumer.runDir, 'turn-0/failure.json'), 'utf8')),
  ).toMatchObject({ error: 'Synthetic start failure' });
  expect(transport.executeProcess).toHaveBeenCalledTimes(1);
});
it('accepts successful dynamic activation only with its single receipt and initial token answer', async () => {
  const token = `CANARY_DYNAMIC_${'a'.repeat(32)}`;
  const stdout = [
    {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'skill',
            name: 'Skill',
            input: { skill: 'dynamic-context:dynamic-token' },
          },
        ],
      },
    },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'skill', content: token }] },
    },
    { type: 'assistant', message: { content: [{ type: 'text', text: token }] } },
    { type: 'result', is_error: false },
  ]
    .map((row) => JSON.stringify(row))
    .join('\n');
  const { options, env } = await simulate('claude', stdout, '', undefined, async (dir) => {
    await writeFile(join(dir, 'nonce.log'), `${token}\n`);
  });
  await expect(run({ ...options, requireDynamicActivation: true }, env)).resolves.toBe('');
});
it('rejects extra transcript compact boundaries even with one hook pair', async () => {
  const stdout = [
    { type: 'system', subtype: 'compact_boundary' },
    { type: 'system', subtype: 'compact_boundary' },
    { type: 'result', is_error: false },
  ]
    .map((row) => JSON.stringify(row))
    .join('\n');
  const { options, env } = await simulate(
    'claude',
    stdout,
    '',
    (env, cwd) =>
      ['PreCompact', 'PostCompact']
        .map((event) =>
          JSON.stringify({
            event,
            invocationId: env['EVAL_INVOCATION_ID'],
            ts: new Date().toISOString(),
            stdin: JSON.stringify({ cwd, trigger: 'auto' }),
          }),
        )
        .join('\n') + '\n',
  );
  await expect(run({ ...options, compaction: { trigger: 'auto', count: 1 } }, env)).rejects.toThrow(
    /compaction/i,
  );
});

it('uses documented print-mode stdin for a pressure prompt with bounded launch arguments', async () => {
  const options = await setup('claude');
  const payload = await readFile(
    new URL('./fixtures/2/dynamic/workspace/filler.txt', import.meta.url),
    'utf8',
  );
  const plan = launchPlan({ ...options, prompt: payload, contextOnly: true }, {});
  expect(plan.argv).not.toContain(payload);
  expect(plan.argv[0]).toBe('-p');
  expect(plan).toMatchObject({ stdin: payload });
  expect(plan.argv.every((arg) => Buffer.byteLength(arg) < 131072)).toBe(true);
});

it('keeps pressure input out of version probes and reserves one slot for its conversation', async () => {
  const payload = await readFile(
    new URL('./fixtures/2/dynamic/workspace/filler.txt', import.meta.url),
    'utf8',
  );
  const { options, env } = await simulate('claude', '{"type":"result","is_error":false}');
  await run({ ...options, prompt: payload, contextOnly: true }, env);
  const calls = vi.mocked(transport.executeProcess).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[0]?.[1]).toEqual(['--version']);
  expect(calls[0]?.[2]).not.toHaveProperty('stdin');
  expect(calls[1]?.[2]).toMatchObject({ stdin: payload });
  expect(JSON.parse(await readFile(join(options.state, 'counts.json'), 'utf8'))).toEqual({
    claude: 1,
    codex: 0,
  });
});
it('redacts stdin in dry plans before any launch metadata is persisted', async () => {
  const options = await setup('claude');
  const plan = launchPlan(
    { ...options, prompt: 'test-stdin-secret', contextOnly: true },
    { CLAUDE_CODE_OAUTH_TOKEN: 'test-stdin-secret' },
  );
  const output = dryRun(plan);
  expect(output).not.toContain('test-stdin-secret');
  expect(JSON.parse(output)).toMatchObject({ stdin: '[REDACTED]' });
});
it('uses isolated short shell scratch without inheriting a caller override', async () => {
  const options = await setup('claude');
  const plan = launchPlan(options, { CLAUDE_CODE_TMPDIR: '/outside' });
  expect(plan.env['CLAUDE_CODE_TMPDIR']).toBe(options.consumer.claudeTemp);
});

it('refuses credentials embedded in stdin before reserving or starting a host', async () => {
  const options = await setup('claude');
  const spy = vi
    .spyOn(transport, 'executeProcess')
    .mockRejectedValue(new Error('Transport forbidden in guard test'));
  await expect(
    run(
      { ...options, dry: false, contextOnly: true, prompt: 'stdin-test-secret' },
      {
        CLAUDE_CODE_OAUTH_TOKEN: 'stdin-test-secret',
        EVALS_LIVE: '1',
      },
    ),
  ).rejects.toThrow(/Credential found/);
  expect(spy).not.toHaveBeenCalled();
  await expect(readFile(join(options.state, 'counts.json'))).rejects.toThrow();
});

it('refuses a long per-user shell temp path before any reservation or process start', async () => {
  const options = await setup('claude');
  const spy = vi
    .spyOn(transport, 'executeProcess')
    .mockRejectedValue(new Error('Transport forbidden in temp-path guard test'));
  await expect(
    run(
      {
        ...options,
        dry: false,
        consumer: {
          ...options.consumer,
          claudeTemp: join(options.consumer.root, 'long-temp-root-'.repeat(8)),
        },
      },
      {
        CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-test-credential',
        EVALS_LIVE: '1',
      },
    ),
  ).rejects.toThrow(/44.byte.*temp|temp.*44.byte/i);
  expect(spy).not.toHaveBeenCalled();
  await expect(readFile(join(options.state, 'counts.json'))).rejects.toThrow();
});
it('uses app-server only for isolated Codex hook trials', async () => {
  const options = await setup('codex');
  const consumer = { ...options.consumer, hookTrial: { mode: 'allow', blockOnFailure: false } };
  const plan = launchPlan({ ...options, consumer }, { CODEX_API_KEY: 'secret' });
  expect(plan.argv).toEqual(['app-server', '-c', 'cli_auth_credentials_store="ephemeral"']);
  expect(plan.stdin).toBe('Draft notes');
  expect(plan.env['HOME']).toBe(consumer.home);
  expect(plan.env['CODEX_HOME']).toBe(consumer.hostHome);
  expect(plan.env['EFFECTS']).toBe(join(consumer.root, 'effects'));
  expect(dryRun(plan)).not.toContain('secret');
});
it('shows the app-server model in dry plans and refuses a credential embedded in it', async () => {
  const options = await setup('codex');
  const consumer = { ...options.consumer, hookTrial: { mode: 'allow', blockOnFailure: false } };
  const plan = launchPlan({ ...options, consumer }, { CODEX_API_KEY: 'secret' });
  expect(JSON.parse(dryRun(plan))).toMatchObject({ appModel: 'test-choice' });
  await expect(
    run(
      { ...options, consumer, model: 'secret', dry: false },
      { CODEX_API_KEY: 'secret', EVALS_LIVE: '1' },
    ),
  ).rejects.toThrow(/Credential found/);
});

it('retains app-server notifications and turn identity in the isolated evidence tree', async () => {
  const app = await import('./codex-app-transport.js');
  const { CodexAppSession } = await import('./codex-app-server.js');
  const options = await setup('codex');
  const consumer = { ...options.consumer, hookTrial: { mode: 'allow', blockOnFailure: false } };
  vi.spyOn(transport, 'executeProcess').mockResolvedValue({
    stdout: 'version',
    stderr: '',
    exitCode: 0,
    timedOut: false,
    outputLimit: false,
  });
  vi.spyOn(app, 'executeCodexApp').mockImplementation(async (_binary, _argv, plan, settings) => {
    await appendFile(
      join(consumer.runDir, 'hooks.jsonl'),
      JSON.stringify({
        event: 'SessionStart',
        ts: new Date().toISOString(),
        invocationId: plan.env['EVAL_INVOCATION_ID'],
        stdin: JSON.stringify({ cwd: consumer.project, session_id: 'thread' }),
      }) + '\n',
    );
    const session = new CodexAppSession(settings);
    session.start();
    session.receive({ id: 1, result: { userAgent: 'test', codexHome: consumer.hostHome } });
    session.receive({ id: 2, result: { type: 'apiKey' } });
    session.receive({
      id: 3,
      result: {
        thread: { id: 'thread' },
        model: 'model',
        cwd: consumer.project,
        approvalPolicy: 'never',
        activePermissionProfile: { id: 'eval-trial' },
      },
    });
    session.receive({ id: 4, result: { turn: { id: 'turn', status: 'inProgress' } } });
    const notice = {
      detail: 'synthetic\nkey',
      method: 'turn/completed',
      params: { threadId: 'thread', turn: { id: 'turn', status: 'completed', error: null } },
    };
    session.receive(notice);
    return {
      stdout: JSON.stringify(notice) + '\n',
      stderr: '',
      exitCode: 0,
      timedOut: false,
      outputLimit: false,
      session,
    };
  });
  await expect(
    run({ ...options, consumer, dry: false }, { EVALS_LIVE: '1', CODEX_API_KEY: 'synthetic\nkey' }),
  ).resolves.toBe('thread');
  const dir = join(consumer.runDir, 'turn-0');
  expect(JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'))).toMatchObject({
    sessionId: 'thread',
    turnId: 'turn',
    failed: false,
  });
  const captured = await readFile(join(dir, 'notifications.jsonl'), 'utf8');
  expect(captured).toContain('turn/completed');
  expect(captured).not.toContain('synthetic\\nkey');
  expect(await readFile(join(dir, 'transcript.jsonl'), 'utf8')).not.toContain('synthetic\\nkey');
});

it('keeps app-server credentials out of version and host process environments', async () => {
  const app = await import('./codex-app-transport.js');
  const { CodexAppSession } = await import('./codex-app-server.js');
  const options = await setup('codex');
  const consumer = { ...options.consumer, hookTrial: { mode: 'allow', blockOnFailure: false } };
  const version = vi.spyOn(transport, 'executeProcess').mockResolvedValue({
    stdout: 'version',
    stderr: '',
    exitCode: 0,
    timedOut: false,
    outputLimit: false,
  });
  const server = vi
    .spyOn(app, 'executeCodexApp')
    .mockImplementation((_binary, _argv, plan, settings) => {
      expect(settings.apiKey).toBe('synthetic-key');
      expect(plan.env['CODEX_API_KEY']).toBeUndefined();
      expect(plan.env['OPENAI_API_KEY']).toBeUndefined();
      expect(plan.env['CLAUDE_CODE_OAUTH_TOKEN']).toBeUndefined();
      const session = new CodexAppSession(settings);
      return Promise.resolve({
        stdout: '',
        stderr: '',
        exitCode: 1,
        timedOut: false,
        outputLimit: false,
        protocolError: 'synthetic failure',
        session,
      });
    });
  await expect(
    run(
      { ...options, consumer, dry: false },
      {
        EVALS_LIVE: '1',
        CODEX_API_KEY: 'synthetic-key',
        OPENAI_API_KEY: 'other-key',
        CLAUDE_CODE_OAUTH_TOKEN: 'other-token',
      },
    ),
  ).rejects.toThrow();
  expect(server).toHaveBeenCalledOnce();
  const probe = version.mock.calls[0]?.[2];
  expect(probe?.env['CODEX_API_KEY']).toBeUndefined();
  expect(probe?.env['OPENAI_API_KEY']).toBeUndefined();
  expect(probe?.env['CLAUDE_CODE_OAUTH_TOKEN']).toBeUndefined();
  expect(
    await run(
      { ...options, consumer, prompt: 'synthetic-key', dry: true },
      { CODEX_API_KEY: 'synthetic-key' },
    ),
  ).not.toContain('synthetic-key');
});

it.each(['success', 'protocol-error', 'thrown'] as const)(
  'redacts host-derived identifiers and errors in %s result artifacts',
  async (mode) => {
    const app = await import('./codex-app-transport.js');
    const { CodexAppSession } = await import('./codex-app-server.js');
    const options = await setup('codex');
    const consumer = { ...options.consumer, hookTrial: { mode: 'allow', blockOnFailure: false } };
    const secret = 'synthetic\nkey';
    const identity = `echo-${secret}`;
    vi.spyOn(transport, 'executeProcess').mockResolvedValue({
      stdout: `version-${secret}`,
      stderr: '',
      exitCode: 0,
      timedOut: false,
      outputLimit: false,
    });
    vi.spyOn(app, 'executeCodexApp').mockImplementation(async (_binary, _argv, plan, settings) => {
      if (mode === 'thrown') throw new Error(`error-${secret}`);
      await appendFile(
        join(consumer.runDir, 'hooks.jsonl'),
        JSON.stringify({
          event: 'SessionStart',
          ts: new Date().toISOString(),
          invocationId: plan.env['EVAL_INVOCATION_ID'],
          stdin: JSON.stringify({ cwd: consumer.project, session_id: identity }),
        }) + '\n',
      );
      const session = new CodexAppSession(settings);
      session.start();
      session.receive({ id: 1, result: { userAgent: 'test', codexHome: consumer.hostHome } });
      session.receive({ id: 2, result: { type: 'apiKey' } });
      session.receive({
        id: 3,
        result: {
          thread: { id: identity },
          model: identity,
          cwd: consumer.project,
          approvalPolicy: 'never',
          activePermissionProfile: { id: 'eval-trial' },
        },
      });
      session.receive({ id: 4, result: { turn: { id: identity, status: 'inProgress' } } });
      session.receive({
        method: 'turn/completed',
        params: { threadId: identity, turn: { id: identity, status: 'completed', error: null } },
      });
      return {
        stdout: '',
        stderr: '',
        exitCode: 0,
        timedOut: false,
        outputLimit: false,
        session,
        ...(mode === 'protocol-error' ? { protocolError: `error-${secret}` } : {}),
      };
    });
    const result = run(
      { ...options, consumer, dry: false },
      { EVALS_LIVE: '1', CODEX_API_KEY: secret },
    );
    if (mode === 'success') await expect(result).resolves.toBeDefined();
    else {
      const error: unknown = await result.catch((e: unknown) => e);
      expect(String(error)).not.toContain(secret);
    }
    const dir = join(consumer.runDir, 'turn-0');
    for (const file of mode === 'success' ? ['result.json'] : ['result.json', 'failure.json']) {
      const contents = await readFile(join(dir, file), 'utf8');
      expect(contents).not.toContain('synthetic\\nkey');
      expect(JSON.parse(contents)).toBeDefined();
    }
  },
);
