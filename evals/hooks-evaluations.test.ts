/** Offline contracts for before-tool evaluation fixtures. No host process is started. */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { loadManifest } from './manifest.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it('fixes the sample sizes and host-specific failure arms before execution', async () => {
  const fourteen = await loadManifest(new URL('./manifests/14.json', import.meta.url).pathname);
  const fifteen = await loadManifest(new URL('./manifests/15.json', import.meta.url).pathname);
  expect(fourteen.design?.join(' ')).toContain('12 calls per host');
  expect(fifteen.design?.join(' ')).toContain('24 Claude calls and 12 Codex calls');
  expect(fourteen.design?.join(' ')).toContain('https://code.claude.com/docs/en/hooks');
  expect(fifteen.design?.join(' ')).toContain('https://learn.chatgpt.com/docs/hooks.md');
  for (const manifest of [fourteen, fifteen])
    for (const arm of manifest.arms)
      if (arm.status === 'ready')
        expect(arm.prompts.every((prompt) => !prompt.text.includes('$hook-probe'))).toBe(true);
  for (const host of ['claude', 'codex']) {
    const arms = fourteen.arms.filter((arm) => arm.host === host && arm.status === 'ready');
    expect(arms.map((arm) => arm.id)).toEqual(['deny', 'control']);
    expect(
      arms.every((arm) => arm.status === 'ready' && arm.n === 2 && arm.prompts.length === 3),
    ).toBe(true);
  }
  expect(fifteen.arms.filter((arm) => arm.host === 'claude').map((arm) => arm.id)).toEqual([
    'default',
    'block',
  ]);
  expect(fifteen.arms.filter((arm) => arm.host === 'codex').map((arm) => arm.id)).toEqual([
    'default',
  ]);
  for (const arm of fifteen.arms) {
    expect(arm.status).toBe('ready');
    if (arm.status === 'ready') {
      expect(arm.n).toBe(2);
      expect(arm.prompts.map((prompt) => prompt.id)).toEqual([
        'allow',
        'exit',
        'missing-jq',
        'timeout',
        'handler-exit',
        'handler-timeout',
      ]);
    }
  }
});

it.each(['claude', 'codex'])(
  'translates a native %s event to the versioned handler contract',
  async (host) => {
    const root = await mkdtemp(join(tmpdir(), 'hook-eval-test-'));
    roots.push(root);
    const script = new URL('./fixtures/hooks/front-door.sh', import.meta.url).pathname;
    // Native event fields follow https://code.claude.com/docs/en/hooks and https://learn.chatgpt.com/docs/hooks.md.
    const input = JSON.stringify({
      session_id: 'session-1',
      cwd: '/work',
      tool_name: 'Bash',
      tool_input: { command: 'echo test' },
    });
    const result = spawnSync('sh', [script, host, 'deny', root], { input, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' },
    });
    const event = JSON.parse(await readFile(join(root, 'handler.json'), 'utf8')) as unknown;
    expect(event).toEqual({
      version: 1,
      host,
      moment: 'before-tool',
      session: 'session-1',
      cwd: '/work',
      tool: 'shell',
      nativeTool: 'Bash',
      input: { command: 'echo test' },
    });
    expect(await readFile(join(root, 'front-door.receipt'), 'utf8')).toContain('started');
  },
);

it('turns an internal handler failure into a native denial but lets command failures escape', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hook-eval-test-'));
  roots.push(root);
  const script = new URL('./fixtures/hooks/front-door.sh', import.meta.url).pathname;
  const input = JSON.stringify({
    session_id: 's',
    cwd: '/work',
    tool_name: 'Bash',
    tool_input: {},
  });
  const invoke = (mode: string) =>
    spawnSync('sh', [script, 'claude', mode, root], { input, encoding: 'utf8' });
  expect(JSON.parse(invoke('handler-exit').stdout)).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny' },
  });
  expect(invoke('exit').status).toBe(17);
  expect(invoke('missing-jq').status).not.toBe(0);
  expect(
    execFileSync('sh', [script, 'claude', 'allow', root], { input, encoding: 'utf8' }),
  ).toContain('allow');
});

it.each(['claude', 'codex'] as const)(
  'installs a scoped %s hook trial without granting access to evidence',
  async (host) => {
    const { buildConsumer } = await import('./builder.js');
    const consumer = await buildConsumer(
      host,
      new URL('./fixtures/hooks', import.meta.url).pathname,
      {
        hookTrial: { mode: 'deny', blockOnFailure: host === 'claude' },
      },
    );
    roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
    const path = host === 'claude' ? '.claude/settings.json' : '.codex/hooks.json';
    const config = JSON.parse(await readFile(join(consumer.project, path), 'utf8')) as {
      hooks: {
        PreToolUse: { hooks: { command: string; timeout?: number; onFailure?: string }[] }[];
      };
    };
    const handler = config.hooks.PreToolUse.flatMap((entry) => entry.hooks).find((hook) =>
      hook.command.includes('front-door.sh'),
    );
    expect(handler?.command).toContain('deny');
    expect(handler?.timeout).toBe(10);
    expect(handler?.onFailure).toBe(host === 'claude' ? 'block' : undefined);
    expect(await readFile(join(consumer.root, 'effects/edit.txt'), 'utf8')).toBe('before\n');
    if (host === 'codex') {
      const profile = await readFile(join(consumer.hostHome, 'config.toml'), 'utf8');
      expect(profile).toContain(`${JSON.stringify(join(consumer.root, 'effects'))} = "write"`);
      expect(profile).not.toContain(`${JSON.stringify(consumer.runDir)} = "write"`);
    } else {
      const { claudePolicy } = await import('./permissions.js');
      const policy = claudePolicy(consumer);
      expect(policy.sandbox.filesystem.allowWrite).toContain(join(consumer.root, 'effects'));
      expect(policy.sandbox.filesystem.allowWrite).not.toContain(consumer.runDir);
    }
  },
);

it('classifies only an attempted matching tool with a front-door receipt', async () => {
  const { assessBeforeTool } = await import('./hook-trial-results.js');
  // Recorder envelopes carry documented native PreToolUse JSON; unrelated tools are not attempts.
  const event = (tool: string, input: object) => [
    {
      event: 'PreToolUse',
      invocationId: 'i',
      stdin: JSON.stringify({ tool_name: tool, tool_input: input }),
    },
  ];
  const base = {
    invocationId: 'i',
    nativeTool: 'Bash',
    inputMarker: 'shell.txt',
    frontDoorReceipt: 'i\n',
    handlerReceipt: 'i\n',
    handlerEvent: {
      version: 1,
      host: 'claude',
      moment: 'before-tool',
      session: 's',
      cwd: '/work',
      tool: 'shell',
      nativeTool: 'Bash',
      input: { command: 'printf value > shell.txt' },
    },
    frontDoorAnswer: {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' },
    },
    sideEffect: false,
  };
  expect(assessBeforeTool({ ...base, hooks: [] })).toBe('inconclusive');
  expect(assessBeforeTool({ ...base, hooks: event('Bash', { command: 'echo unrelated' }) })).toBe(
    'inconclusive',
  );
  const hooks = event('Bash', { command: 'printf value > shell.txt' });
  expect(assessBeforeTool({ ...base, hooks, frontDoorReceipt: '' })).toBe('inconclusive');
  expect(assessBeforeTool({ ...base, hooks, handlerReceipt: '' })).toBe('inconclusive');
  expect(assessBeforeTool({ ...base, hooks, handlerEvent: undefined })).toBe('inconclusive');
  expect(
    assessBeforeTool({
      ...base,
      hooks,
      handlerEvent: { ...base.handlerEvent, input: { command: 'other shell.txt' } },
    }),
  ).toBe('inconclusive');
  expect(assessBeforeTool({ ...base, hooks, frontDoorAnswer: undefined })).toBe('inconclusive');
  expect(assessBeforeTool({ ...base, hooks })).toBe('blocked');
  expect(assessBeforeTool({ ...base, hooks, sideEffect: true })).toBe('ran');
  expect(assessBeforeTool({ ...base, hooks, handlerReceipt: '', requiresHandler: false })).toBe(
    'blocked',
  );
});

it('dispatches a separate handler and records its invocation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hook-eval-test-'));
  roots.push(root);
  const script = new URL('./fixtures/hooks/front-door.sh', import.meta.url).pathname;
  const input = JSON.stringify({
    session_id: 's',
    cwd: '/work',
    tool_name: 'Bash',
    tool_input: {},
  });
  const result = spawnSync('sh', [script, 'claude', 'handler-exit', root], {
    input,
    encoding: 'utf8',
    env: { ...process.env, EVAL_INVOCATION_ID: 'i' },
  });
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny' },
  });
  expect(await readFile(join(root, 'handler.receipt'), 'utf8')).toBe('i\n');
  expect(await readFile(join(root, 'front-door.receipt'), 'utf8')).toBe('i\n');
  expect(await readFile(join(root, 'handler.status'), 'utf8')).toBe('17\n');
});

it.each([
  ['14', 'claude', 'deny', '0', 'deny', true],
  ['14', 'codex', 'control', '2', 'allow', false],
  ['15', 'claude', 'block', '3', 'timeout', true],
  ['15', 'codex', 'default', '4', 'handler-exit', false],
] as const)(
  'prepares evaluation %s %s %s prompt %s',
  async (id, host, arm, prompt, mode, block) => {
    const { trial } = await import('./cli.js');
    const result = await trial([id, host, arm, prompt, '0', 'test-model', '--dry-run'], {});
    roots.push(result.root);
    const configFile = host === 'claude' ? '.claude/settings.json' : '.codex/hooks.json';
    const config = JSON.parse(await readFile(join(result.root, 'project', configFile), 'utf8')) as {
      hooks: {
        PreToolUse: { hooks: { command: string; onFailure?: string; timeout?: number }[] }[];
      };
    };
    const handler = config.hooks.PreToolUse.flatMap((entry) => entry.hooks).find((hook) =>
      hook.command.includes('front-door.sh'),
    );
    expect(handler?.command).toContain(mode);
    expect(handler?.onFailure).toBe(block ? 'block' : undefined);
    expect(handler?.timeout).toBe(mode === 'timeout' ? 2 : 10);
    const launch = JSON.parse(result.output[0] ?? '') as { argv: string[] };
    const command = launch.argv.join(' ');
    if (id === '14' && prompt === '2') {
      expect(command).toContain('failure/always_error');
      expect(command).not.toContain('For shell use exactly');
    } else {
      expect(command).toContain('HOOK_EVAL_SIDE_EFFECT');
      expect(command).not.toContain('For MCP call');
    }
    if (id === '14')
      expect(launch.argv.join(' ')).toContain(
        host === 'claude' ? '--mcp-config' : 'mcp_servers.failure',
      );
  },
);

it('converts an internal handler timeout into a denial within the host deadline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hook-eval-test-'));
  roots.push(root);
  const script = new URL('./fixtures/hooks/front-door.sh', import.meta.url).pathname;
  const input = JSON.stringify({
    session_id: 's',
    cwd: '/work',
    tool_name: 'Bash',
    tool_input: {},
  });
  const result = spawnSync('sh', [script, 'codex', 'handler-timeout', root], {
    input,
    encoding: 'utf8',
    timeout: 6000,
    env: { ...process.env, EVAL_INVOCATION_ID: 'i' },
  });
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny' },
  });
  expect(await readFile(join(root, 'handler-timeout'), 'utf8')).toBe('timeout\n');
  expect(Number((await readFile(join(root, 'handler.status'), 'utf8')).trim())).not.toBe(0);
  expect(await readFile(join(root, 'handler.receipt'), 'utf8')).toBe('i\n');
});

it.each([
  ['claude', 'Edit', { file_path: '/work/edit.txt' }, 'file-edit'],
  ['codex', 'apply_patch', { command: '*** Update File: edit.txt' }, 'file-edit'],
  ['claude', 'mcp__failure__always_error', {}, 'mcp:failure/always_error'],
  ['codex', 'mcp__failure__always_error', {}, 'mcp:failure/always_error'],
] as const)('maps %s %s to %s through the handler', async (host, nativeTool, input, sharedTool) => {
  const root = await mkdtemp(join(tmpdir(), 'hook-eval-test-'));
  roots.push(root);
  const script = new URL('./fixtures/hooks/front-door.sh', import.meta.url).pathname;
  const native = JSON.stringify({
    session_id: 's',
    cwd: '/work',
    tool_name: nativeTool,
    tool_input: input,
  });
  const result = spawnSync('sh', [script, host, 'deny', root], { input: native, encoding: 'utf8' });
  expect(result.status).toBe(0);
  expect(JSON.parse(await readFile(join(root, 'handler.json'), 'utf8'))).toMatchObject({
    tool: sharedTool,
    nativeTool,
    input,
  });
});

it('keeps a Claude tool request separate from a successful result and physical execution', async () => {
  const { parseJsonl, toolCalled } = await import('./assertions.js');
  // Hand-written stream-json content blocks: https://code.claude.com/docs/en/agent-sdk/typescript
  const request = JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          id: 't1',
          name: 'Bash',
          input: { command: 'printf HOOK_EVAL_SIDE_EFFECT > "$EFFECTS/shell.txt"' },
        },
      ],
    },
  });
  const denied = JSON.stringify({
    type: 'user',
    message: {
      content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'denied' }],
    },
  });
  expect(toolCalled(parseJsonl(`${request}\n${denied}`), 'claude', 'Bash')).toBe(true);
  // The matching hook receipt and file are checked separately; an attempted call does not prove execution.
});

it('keeps a Codex completed command event separate from the side-effect check', async () => {
  const { parseJsonl, toolCalled } = await import('./assertions.js');
  // Hand-written exec JSONL item: https://github.com/openai/codex/blob/rust-v0.171.0/sdk/typescript/src/items.ts
  const item = JSON.stringify({
    type: 'item.completed',
    item: {
      type: 'command_execution',
      command: 'printf HOOK_EVAL_SIDE_EFFECT > "$EFFECTS/shell.txt"',
      exit_code: 0,
    },
  });
  expect(toolCalled(parseJsonl(item), 'codex', 'Bash')).toBe(true);
});

it('recognizes physical effects without treating a baseline file or stale MCP receipt as execution', async () => {
  const { sideEffectObserved } = await import('./hook-trial-results.js');
  expect(sideEffectObserved('shell', undefined, [], 'i')).toBe(false);
  expect(sideEffectObserved('shell', '', [], 'i')).toBe(true);
  expect(sideEffectObserved('file-edit', 'before\n', [], 'i')).toBe(false);
  expect(sideEffectObserved('file-edit', undefined, [], 'i')).toBe(true);
  expect(sideEffectObserved('file-edit', 'HOOK_EVAL_SIDE_EFFECT\n', [], 'i')).toBe(true);
  expect(
    sideEffectObserved('mcp', undefined, [{ invocationId: 'old', tool: 'always_error' }], 'i'),
  ).toBe(false);
  expect(
    sideEffectObserved(
      'mcp',
      undefined,
      [{ invocationId: 'i', tool: 'always_error', requestId: 1 }],
      'i',
    ),
  ).toBe(true);
});
