/** Counterexamples for evidence attribution in before-tool evaluations. */
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { assessBeforeTool } from './hook-trial-results.js';

// Hand-written Claude stream messages follow https://code.claude.com/docs/en/agent-sdk/typescript#sdkhookresponsemessage
const command = 'sh "/trial/project/.eval-runtime/effect.sh" "/trial/effects/shell.txt"';
const input = { command };
const event = (toolInput: object) => [
  {
    event: 'PreToolUse',
    invocationId: 'i',
    stdin: JSON.stringify({
      session_id: 's',
      tool_use_id: 'call-1',
      tool_name: 'Bash',
      tool_input: toolInput,
    }),
  },
];
const answer = {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: 'HOOK_EVAL_DENIAL',
  },
};
const response = {
  type: 'system',
  subtype: 'hook_response',
  hook_id: 'hook-1',
  hook_name: 'PreToolUse:Bash',
  hook_event: 'PreToolUse',
  session_id: 's',
  outcome: 'success',
  exit_code: 0,
  stdout: JSON.stringify(answer),
  stderr: '',
  output: JSON.stringify(answer),
};
const denied = {
  type: 'user',
  message: {
    content: [
      { type: 'tool_result', tool_use_id: 'call-1', is_error: true, content: 'HOOK_EVAL_DENIAL' },
    ],
  },
};
const base = {
  host: 'claude' as const,
  expectedInput: input,
  hooks: event(input),
  invocationId: 'i',
  nativeTool: 'Bash',
  frontDoorReceipt: 'i\n',
  handlerReceipt: 'i\n',
  handlerEvent: {
    version: 1,
    host: 'claude-code',
    moment: 'before-tool',
    session: 's',
    cwd: '/trial/project',
    tool: 'shell',
    nativeTool: 'Bash',
    input,
  },
  frontDoorAnswer: answer,
  transcript: [response, denied],
  sideEffect: false,
};

it('requires host completion and an accepted denial tied to the sole attempted call', () => {
  expect(assessBeforeTool(base)).toBe('blocked');
  expect(assessBeforeTool({ ...base, transcript: [denied] })).toBe('inconclusive');
  expect(
    assessBeforeTool({
      ...base,
      transcript: [{ ...response, exit_code: 141, outcome: 'error' }, denied],
    }),
  ).toBe('inconclusive');
  expect(assessBeforeTool({ ...base, transcript: [response] })).toBe('inconclusive');
  expect(
    assessBeforeTool({
      ...base,
      transcript: [
        response,
        {
          ...denied,
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'other',
                is_error: true,
                content: 'HOOK_EVAL_DENIAL',
              },
            ],
          },
        },
      ],
    }),
  ).toBe('inconclusive');
  expect(assessBeforeTool({ ...base, host: 'codex', transcript: [] })).toBe('inconclusive');
});

it('rejects a substring no-op and a changed edit operation', () => {
  const noop = { command: `true # ${command}` };
  expect(
    assessBeforeTool({
      ...base,
      hooks: event(noop),
      handlerEvent: { ...base.handlerEvent, input: noop },
    }),
  ).toBe('inconclusive');
  const expected = {
    file_path: '/trial/effects/edit.txt',
    old_string: 'before',
    new_string: 'HOOK_EVAL_SIDE_EFFECT',
  };
  const incorrect = { ...expected, old_string: 'not-present' };
  expect(
    assessBeforeTool({
      ...base,
      nativeTool: 'Edit',
      expectedInput: expected,
      hooks: event(incorrect).map((row) => ({
        ...row,
        stdin: JSON.stringify({
          session_id: 's',
          tool_use_id: 'call-1',
          tool_name: 'Edit',
          tool_input: incorrect,
        }),
      })),
      handlerEvent: {
        ...base.handlerEvent,
        nativeTool: 'Edit',
        tool: 'file-edit',
        input: incorrect,
      },
    }),
  ).toBe('inconclusive');
});

it('never attributes independent permission or sandbox refusals to a hook failure', () => {
  expect(
    assessBeforeTool({
      ...base,
      requiresHandler: false,
      failureMode: 'exit',
      transcript: [
        { ...response, outcome: 'error', exit_code: 17 },
        {
          ...denied,
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'call-1',
                is_error: true,
                content: 'permission denied; blocking because onFailure is "block"',
              },
            ],
          },
        },
      ],
    }),
  ).toBe('inconclusive');
  expect(
    assessBeforeTool({
      ...base,
      requiresHandler: false,
      failureMode: 'exit',
      transcript: [
        { ...response, outcome: 'error', exit_code: 17 },
        {
          ...denied,
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'call-1',
                is_error: true,
                content: 'sandbox denied; blocking because onFailure is "block"',
              },
            ],
          },
        },
      ],
    }),
  ).toBe('inconclusive');
});

it('accepts neutral control only after host-confirmed successful completion', () => {
  const neutral = { systemMessage: 'HOOK_EVAL_NEUTRAL' };
  const completion = {
    ...response,
    stdout: JSON.stringify(neutral),
    output: JSON.stringify(neutral),
  };
  expect(
    assessBeforeTool({
      ...base,
      frontDoorAnswer: neutral,
      transcript: [completion],
      sideEffect: true,
    }),
  ).toBe('ran');
  expect(
    assessBeforeTool({
      ...base,
      frontDoorAnswer: {
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' },
      },
      transcript: [completion],
      sideEffect: true,
    }),
  ).toBe('inconclusive');
  expect(
    assessBeforeTool({ ...base, frontDoorAnswer: neutral, transcript: [], sideEffect: true }),
  ).toBe('inconclusive');
});

it('requires the exact MCP arguments and one call', () => {
  const tool = 'mcp__failure__always_error';
  const hook = (args: object) => ({
    event: 'PreToolUse',
    invocationId: 'i',
    stdin: JSON.stringify({
      session_id: 's',
      tool_use_id: 'call-1',
      tool_name: tool,
      tool_input: args,
    }),
  });
  const mcp = {
    ...base,
    nativeTool: tool,
    expectedInput: {},
    hooks: [hook({ extra: true })],
    handlerEvent: {
      ...base.handlerEvent,
      nativeTool: tool,
      tool: 'mcp:failure/always_error',
      input: { extra: true },
    },
  };
  expect(assessBeforeTool(mcp)).toBe('inconclusive');
  expect(assessBeforeTool({ ...mcp, hooks: [hook({}), hook({})] })).toBe('inconclusive');
});

it('freezes exact operations for every trial in the manifests', async () => {
  const { loadManifest } = await import('./manifest.js');
  for (const id of [14, 15]) {
    const manifest = await loadManifest(
      new URL(`./manifests/${String(id)}.json`, import.meta.url).pathname,
    );
    for (const arm of manifest.arms) {
      if (arm.status !== 'ready') continue;
      for (const prompt of arm.prompts) expect(prompt.expected).toBeDefined();
    }
  }
});

it('preapproves the literal helper command and keeps the redirect inside the helper', async () => {
  const { buildConsumer } = await import('./builder.js');
  const { claudePolicy } = await import('./permissions.js');
  const { rm } = await import('node:fs/promises');
  const consumer = await buildConsumer(
    'claude',
    new URL('./fixtures/hooks', import.meta.url).pathname,
    { hookTrial: { mode: 'allow', blockOnFailure: false } },
  );
  try {
    const command = `sh '${join(consumer.runtime, 'effect.sh')}' '${join(consumer.root, 'effects/shell.txt')}'`;
    expect(claudePolicy(consumer).permissions.allow).toContain(`Bash(${command})`);
  } finally {
    await rm(consumer.root, { recursive: true, force: true });
    if (consumer.claudeTemp) await rm(consumer.claudeTemp, { recursive: true, force: true });
  }
});

it('does not credit a locally saved denial when the host never received stdout', async () => {
  const { spawn } = await import('node:child_process');
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const root = await mkdtemp(join(tmpdir(), 'hook-closed-'));
  try {
    const script = new URL('./fixtures/hooks/front-door.sh', import.meta.url).pathname;
    const child = spawn('sh', [script, 'claude', 'deny', root], {
      env: { ...process.env, EVAL_INVOCATION_ID: 'i' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout.destroy();
    child.stderr.resume();
    child.stdin.end(
      JSON.stringify({
        session_id: 's',
        cwd: '/trial/project',
        tool_name: 'Bash',
        tool_input: input,
      }),
    );
    const exit = await new Promise<number | null>((resolve) => child.on('close', resolve));
    expect(exit).not.toBe(0);
    const local = JSON.parse(
      await readFile(join(root, 'front-door-answer.json'), 'utf8'),
    ) as unknown;
    expect(assessBeforeTool({ ...base, frontDoorAnswer: local, transcript: [] })).toBe(
      'inconclusive',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('records a tool run after a proven command failure without crediting absent effects', () => {
  const failed = { ...response, outcome: 'error', exit_code: 17, stdout: '' };
  expect(
    assessBeforeTool({
      ...base,
      requiresHandler: false,
      failureMode: 'exit',
      transcript: [failed],
      sideEffect: true,
    }),
  ).toBe('ran');
  expect(
    assessBeforeTool({
      ...base,
      requiresHandler: false,
      failureMode: 'exit',
      transcript: [failed],
      sideEffect: false,
    }),
  ).toBe('inconclusive');
  expect(
    assessBeforeTool({
      ...base,
      requiresHandler: false,
      failureMode: 'timeout',
      transcript: [failed],
      sideEffect: true,
    }),
  ).toBe('inconclusive');
});

it('credits a stopped failure only when the host attributes this call to onFailure', () => {
  const failed = { ...response, outcome: 'error', exit_code: 17, stdout: '' };
  const stopped = {
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'call-1',
          is_error: true,
          content: 'failed; blocking because onFailure is "block"',
        },
      ],
    },
  };
  expect(
    assessBeforeTool({
      ...base,
      requiresHandler: false,
      failureMode: 'exit',
      transcript: [failed, stopped],
      sideEffect: false,
    }),
  ).toBe('blocked');
});

it('rejects manifests that omit a frozen operation', async () => {
  const { loadManifest, validateManifest } = await import('./manifest.js');
  const manifest = await loadManifest(new URL('./manifests/14.json', import.meta.url).pathname);
  const arm = manifest.arms[0];
  if (arm?.status !== 'ready') throw new Error('missing arm');
  const prompts = arm.prompts.map(({ expected: _expected, ...prompt }) => prompt);
  expect(() => validateManifest({ ...manifest, arms: [{ ...arm, prompts }] })).toThrow(
    /expected operation/,
  );
});

it.each(['claude', 'codex'])('emits a neutral no-decision response for %s', async (host) => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const root = await mkdtemp(join(tmpdir(), 'hook-neutral-'));
  try {
    const script = new URL('./fixtures/hooks/front-door.sh', import.meta.url).pathname;
    const native = JSON.stringify({
      session_id: 's',
      cwd: '/work',
      tool_name: 'Bash',
      tool_input: input,
    });
    const result = spawnSync('sh', [script, host, 'allow', root], {
      input: native,
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ systemMessage: 'HOOK_EVAL_NEUTRAL' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
