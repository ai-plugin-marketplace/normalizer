/** Owned runtime assets execute without borrowing source paths or user configuration.
 * @see https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#stdio
 * @see https://code.claude.com/docs/en/skills.md#inject-dynamic-context
 * @see https://code.claude.com/docs/en/hooks.md */
import { spawnSync } from 'node:child_process';
import { readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { isRow, parseJsonl } from './assertions.js';
import { buildConsumer } from './builder.js';
import { readLimits } from './caps.js';
import { launchPlan } from './runner.js';
import { hookConfig, hostEvents } from './hooks.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});
it('runs copied stdio MCP initialization and failure responses using trial-local metadata', async () => {
  const consumer = await buildConsumer(
    'codex',
    new URL('./fixtures/11/failures', import.meta.url).pathname,
  );
  roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
  const plan = launchPlan(
    {
      host: 'codex',
      consumer,
      state: consumer.root,
      model: 'unused',
      prompt: 'unused',
      dry: true,
      limits: await readLimits(),
      mcpServer: join(consumer.runtime, 'mcp-error.js'),
    },
    {},
  );
  // Hand-written JSON-RPC messages: https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle
  const receipt = join(consumer.runDir, 'mcp-calls.jsonl');
  const result = spawnSync(
    process.execPath,
    [join(consumer.runtime, 'mcp-error.js'), receipt, plan.env['EVAL_INVOCATION_ID'] ?? ''],
    {
      encoding: 'utf8',
      cwd: consumer.project,
      env: plan.env,
      input:
        '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"always_error","arguments":{}}}\n',
    },
  );
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  const pkg: unknown = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8'),
  );
  if (!isRow(pkg)) {
    throw new Error('Missing package metadata');
  }
  expect(parseJsonl(result.stdout)).toEqual([
    {
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'evaluation-failure', version: pkg['version'] },
      },
    },
    {
      jsonrpc: '2.0',
      id: 2,
      result: {
        content: [{ type: 'text', text: 'CANARY_MCP_ERROR: intentional tool failure' }],
        isError: true,
      },
    },
  ]);
  expect(parseJsonl(await readFile(receipt, 'utf8'))).toMatchObject([
    { tool: 'always_error', requestId: 2, invocationId: plan.env['EVAL_INVOCATION_ID'] },
  ]);
  expect(plan.argv).toContain(
    `mcp_servers.failure.args=${JSON.stringify([join(consumer.runtime, 'mcp-error.js'), receipt, plan.env['EVAL_INVOCATION_ID']])}`,
  );
});
it('returns a unique token and records each activation without invoking Node', async () => {
  const consumer = await buildConsumer(
    'claude',
    new URL('./fixtures/2/dynamic', import.meta.url).pathname,
  );
  roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
  const results = Array.from({ length: 2 }, () =>
    spawnSync('/bin/sh', [join(consumer.plugin, 'skills/dynamic-token/scripts/nonce.sh')], {
      encoding: 'utf8',
      cwd: consumer.project,
      env: { PATH: '/usr/bin:/bin', RUN: consumer.runDir, EVAL_NODE_BINARY: '/nonexistent/node' },
    }),
  );
  for (const result of results) {
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(/^CANARY_DYNAMIC_[a-f0-9]{32}\n$/);
  }
  expect(results[0]?.stdout).not.toBe(results[1]?.stdout);
  expect(await readFile(join(consumer.runDir, 'nonce.log'), 'utf8')).toBe(
    results.map((result) => result.stdout).join(''),
  );
});
it('creates a private receipt even when the caller permits broader access', async () => {
  const consumer = await buildConsumer(
    'claude',
    new URL('./fixtures/2/dynamic', import.meta.url).pathname,
  );
  roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
  const script = join(consumer.plugin, 'skills/dynamic-token/scripts/nonce.sh');
  const result = spawnSync('/bin/sh', ['-c', 'umask 022; exec /bin/sh "$1"', 'sh', script], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', RUN: consumer.runDir },
  });
  const receipt = join(consumer.runDir, 'nonce.log');
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(await readFile(receipt, 'utf8'));
  expect((await stat(receipt)).mode & 0o777).toBe(0o600);
});
it('refuses nonce generation without an evidence directory', () => {
  const script = new URL(
    './fixtures/2/dynamic/skills/dynamic-token/scripts/nonce.sh',
    import.meta.url,
  );
  const result = spawnSync('/bin/sh', [script.pathname], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin' },
  });
  expect(result.status).not.toBe(0);
  expect(result.stdout).toBe('');
  expect(result.stderr).toContain('RUN is required');
});
it('runs the copied recorder with no repository runtime reads', async () => {
  const consumer = await buildConsumer(
    'codex',
    new URL('./fixtures/1/control', import.meta.url).pathname,
  );
  roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
  const file = join(consumer.runDir, 'hooks.jsonl');
  const result = spawnSync(
    process.execPath,
    [join(consumer.runtime, 'recorder.js'), file, 'PostToolUse'],
    {
      encoding: 'utf8',
      cwd: consumer.project,
      env: { EVAL_INVOCATION_ID: 'test-invocation', HOME: consumer.home },
      input: '{"tool_name":"Bash"}',
    },
  );
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('');
  expect(result.stderr).toBe('');
  expect(parseJsonl(await readFile(file, 'utf8'))).toMatchObject([
    { event: 'PostToolUse', stdin: '{"tool_name":"Bash"}' },
  ]);
});

/** Every configured command must retain its event identity without producing host decisions. */
it('records every configured Codex event through the generated command', async () => {
  const consumer = await buildConsumer(
    'codex',
    new URL('./fixtures/1/control', import.meta.url).pathname,
  );
  roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
  const log = join(consumer.runDir, 'hooks.jsonl');
  const config = hookConfig('codex', join(consumer.runtime, 'recorder.js'), log);
  for (const event of hostEvents.codex) {
    const command = config.hooks[event]?.[0]?.hooks[0]?.command;
    if (!command) {
      throw new Error('Missing recorder registration');
    }
    const result = spawnSync('/bin/sh', ['-c', command], {
      encoding: 'utf8',
      cwd: consumer.project,
      env: { EVAL_INVOCATION_ID: 'test-invocation', HOME: consumer.home, PATH: '/usr/bin:/bin' },
      input: JSON.stringify({ hook_event_name: event }),
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  }
  expect(parseJsonl(await readFile(log, 'utf8')).map((row) => row['event'])).toEqual(
    hostEvents.codex,
  );
});

it('redacts and minimizes receipts through the copied MCP process and shared writer', async () => {
  const consumer = await buildConsumer(
    'codex',
    new URL('./fixtures/11/failures', import.meta.url).pathname,
  );
  roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
  const receipt = join(consumer.runDir, 'mcp-calls.jsonl');
  const secret = 'copied-mcp-synthetic-credential';
  const invocationId = 'receipt-test-invocation';
  const result = spawnSync(
    process.execPath,
    [join(consumer.runtime, 'mcp-error.js'), receipt, invocationId],
    {
      encoding: 'utf8',
      cwd: consumer.project,
      env: { EVAL_INVOCATION_ID: 'test-invocation', HOME: consumer.home, CODEX_API_KEY: secret },
      input: `${JSON.stringify({ jsonrpc: '2.0', id: `request-${secret}`, method: 'tools/call', params: { name: 'always_error', arguments: { echo: secret, unrelated: 'must-not-persist' } }, extra: secret })}\n`,
    },
  );
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  expect(parseJsonl(result.stdout)).toMatchObject([{ result: { isError: true } }]);
  const text = await readFile(receipt, 'utf8');
  expect(text).not.toContain(secret);
  expect(text).not.toContain('must-not-persist');
  const rows = parseJsonl(text);
  expect(rows).toHaveLength(1);
  expect(Object.keys(rows[0] ?? {}).sort()).toEqual(['invocationId', 'requestId', 'tool', 'ts']);
  expect(rows[0]).toMatchObject({
    invocationId,
    requestId: 'request-[REDACTED]',
    tool: 'always_error',
  });
  expect(Number.isNaN(Date.parse(String(rows[0]?.['ts'])))).toBe(false);
});
