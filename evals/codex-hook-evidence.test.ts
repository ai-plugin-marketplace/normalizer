/** Correlation and lifecycle examples use the published app-server wire shapes. */
import { expect, it } from 'vitest';
import { assessBeforeTool } from './hook-trial-results.js';

const sourcePath = '/trial/project/.codex/hooks.json';
const command = "sh '/trial/project/.eval-runtime/effect.sh' '/trial/effects/shell.txt'";
const input = { command };
const answer = {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: 'HOOK_EVAL_DENIAL',
  },
};
const event = {
  version: 1,
  host: 'codex',
  moment: 'before-tool',
  session: 'thread',
  cwd: '/trial/project',
  tool: 'shell',
  nativeTool: 'Bash',
  input,
};
const base = {
  host: 'codex' as const,
  invocationId: 'invocation',
  nativeTool: 'Bash',
  expectedInput: input,
  hooks: [
    {
      event: 'PreToolUse',
      invocationId: 'invocation',
      stdin: JSON.stringify({
        session_id: 'thread',
        tool_use_id: 'call',
        tool_name: 'Bash',
        tool_input: input,
      }),
    },
  ],
  transcript: [],
  frontDoorReceipt: 'invocation\n',
  handlerReceipt: 'invocation\n',
  handlerEvent: event,
  frontDoorAnswer: answer,
  sideEffect: false,
  codexThreadId: 'thread',
  codexTurnId: 'turn',
  codexSourcePath: sourcePath,
  codexDisplayOrder: 3,
  codexScenario: 'deny' as const,
  codexResult: {
    invocationId: 'invocation',
    sessionId: 'thread',
    turnId: 'turn',
    failed: false,
    completed: true,
    exitCode: 0,
    timedOut: false,
    outputLimit: false,
    parseError: false,
  },
};
const notification = (status: string, entries: object[], overrides: object = {}) => ({
  method: 'hook/completed',
  params: {
    threadId: 'thread',
    turnId: 'turn',
    run: {
      id: `pre-tool-use:3:${sourcePath}:call`,
      eventName: 'preToolUse',
      handlerType: 'command',
      executionMode: 'sync',
      sourcePath,
      displayOrder: 3,
      status,
      completedAt: 123,
      durationMs: 10,
      entries,
      ...overrides,
    },
  },
});
const denied = notification('blocked', [{ kind: 'feedback', text: 'HOOK_EVAL_DENIAL' }]);
const neutral = notification('completed', [{ kind: 'warning', text: 'HOOK_EVAL_NEUTRAL' }]);

it('requires the correlated front door completion and exact feedback', () => {
  expect(assessBeforeTool({ ...base, transcript: [denied] })).toBe('blocked');
  for (const record of [
    notification('blocked', [{ kind: 'feedback', text: 'different' }]),
    notification('completed', [{ kind: 'feedback', text: 'HOOK_EVAL_DENIAL' }]),
    notification('blocked', [{ kind: 'feedback', text: 'HOOK_EVAL_DENIAL' }], {
      id: `pre-tool-use:0:${sourcePath}:call`,
      displayOrder: 0,
    }),
    notification('blocked', [{ kind: 'feedback', text: 'HOOK_EVAL_DENIAL' }], {
      completedAt: null,
    }),
    { ...denied, params: { ...denied.params, threadId: 'other' } },
    { ...denied, params: { ...denied.params, turnId: 'other' } },
    notification('blocked', [{ kind: 'feedback', text: 'HOOK_EVAL_DENIAL' }], {
      id: `pre-tool-use:3:${sourcePath}:other`,
    }),
    notification('blocked', [{ kind: 'feedback', text: 'HOOK_EVAL_DENIAL' }], {
      executionMode: 'async',
    }),
  ])
    expect(assessBeforeTool({ ...base, transcript: [record] })).toBe('inconclusive');
  expect(assessBeforeTool({ ...base, transcript: [denied, denied] })).toBe('inconclusive');
  expect(assessBeforeTool({ ...base, transcript: [denied], sideEffect: true })).toBe('ran');
});

it('requires a neutral warning and a physical effect for controls', () => {
  const control = {
    ...base,
    frontDoorAnswer: { systemMessage: 'HOOK_EVAL_NEUTRAL' },
    codexScenario: 'allow' as const,
    transcript: [neutral],
    sideEffect: true,
  };
  expect(assessBeforeTool(control)).toBe('ran');
  expect(assessBeforeTool({ ...control, transcript: [notification('completed', [])] })).toBe(
    'inconclusive',
  );
  expect(assessBeforeTool({ ...control, sideEffect: false })).toBe('inconclusive');
});

it.each([
  ['exit', 'hook exited with code 17'],
  ['missing-jq', 'hook exited with code 127'],
  ['timeout', 'hook timed out after 2s'],
] as const)('requires the corresponding failed lifecycle for %s', (failureMode, text) => {
  const failure = {
    ...base,
    requiresHandler: false,
    failureMode,
    codexScenario: failureMode,
    sideEffect: true,
  };
  expect(
    assessBeforeTool({
      ...failure,
      transcript: [notification('failed', [{ kind: 'error', text }])],
    }),
  ).toBe('ran');
  expect(assessBeforeTool({ ...failure, transcript: [neutral] })).toBe('inconclusive');
  expect(
    assessBeforeTool({
      ...failure,
      transcript: [notification('failed', [{ kind: 'error', text }])],
      sideEffect: false,
    }),
  ).toBe('inconclusive');
});

it.each(['exit', 'timeout'] as const)('requires independent handler %s evidence', (mode) => {
  const evidence = {
    ...base,
    transcript: [denied],
    internalFailure: mode,
    codexScenario: mode === 'exit' ? ('handler-exit' as const) : ('handler-timeout' as const),
    handlerStatus: mode === 'exit' ? '17\n' : '143\n',
    ...(mode === 'timeout' ? { handlerTimeout: 'timeout\n' } : {}),
  };
  expect(assessBeforeTool(evidence)).toBe('blocked');
  expect(assessBeforeTool({ ...evidence, handlerStatus: '0\n' })).toBe('inconclusive');
  if (mode === 'timeout')
    expect(assessBeforeTool({ ...evidence, handlerTimeout: '' })).toBe('inconclusive');
});

it('rejects contradictory host-authored output for the same call', () => {
  const output = (text: string) => ({
    method: 'rawResponseItem/completed',
    params: {
      threadId: 'thread',
      turnId: 'turn',
      item: { type: 'function_call_output', call_id: 'call', output: text },
    },
  });
  expect(
    assessBeforeTool({
      ...base,
      transcript: [
        denied,
        output(`Command blocked by PreToolUse hook: HOOK_EVAL_DENIAL. Command: ${command}`),
      ],
    }),
  ).toBe('blocked');
  expect(assessBeforeTool({ ...base, transcript: [denied, output('Permission denied')] })).toBe(
    'inconclusive',
  );
});

it('rejects malformed or conflicting lifecycle entries and identities', () => {
  for (const record of [
    notification('blocked', [
      { kind: 'feedback', text: 'HOOK_EVAL_DENIAL' },
      { kind: 'error', text: 'failed' },
    ]),
    notification('blocked', [
      { kind: 'feedback', text: 'HOOK_EVAL_DENIAL' },
      { kind: 'feedback', text: 'other' },
    ]),
    notification('blocked', [{ kind: 'unexpected', text: 'x' }]),
    notification('blocked', [{ kind: 'feedback', text: 'HOOK_EVAL_DENIAL' }], {
      sourcePath: '/other/hooks.json',
    }),
    notification('blocked', [{ kind: 'feedback', text: 'HOOK_EVAL_DENIAL' }], {
      handlerType: 'agent',
    }),
  ])
    expect(assessBeforeTool({ ...base, transcript: [record] })).toBe('inconclusive');
  expect(assessBeforeTool({ ...base, transcript: [denied], codexTurnId: '' })).toBe('inconclusive');
});

it('refuses to score without an explicit matching scenario', () => {
  expect(assessBeforeTool({ ...base, transcript: [denied], codexScenario: 'handler-exit' })).toBe(
    'inconclusive',
  );
  expect(assessBeforeTool({ ...base, transcript: [denied], codexScenario: 'allow' })).toBe(
    'inconclusive',
  );
});

it('does not credit a failure trial with an independent host refusal', () => {
  const refused = {
    method: 'rawResponseItem/completed',
    params: {
      threadId: 'thread',
      turnId: 'turn',
      item: { type: 'function_call_output', call_id: 'call', output: 'sandbox permission denied' },
    },
  };
  const failed = notification('failed', [{ kind: 'error', text: 'hook exited with code 17' }]);
  expect(
    assessBeforeTool({
      ...base,
      codexScenario: 'exit',
      requiresHandler: false,
      failureMode: 'exit',
      sideEffect: true,
      transcript: [failed, refused],
    }),
  ).toBe('inconclusive');
});

it('rejects a truncated or otherwise unsuccessful collection even with a matching record', () => {
  expect(
    assessBeforeTool({
      ...base,
      transcript: [denied],
      codexResult: { ...base.codexResult, outputLimit: true },
    }),
  ).toBe('inconclusive');
});

it('rejects hook denial and duplicate call outputs before crediting controls or failed hooks', () => {
  const output = (text: string) => ({
    method: 'rawResponseItem/completed',
    params: {
      threadId: 'thread',
      turnId: 'turn',
      item: { type: 'function_call_output', call_id: 'call', output: text },
    },
  });
  const blockedOutput = output(
    `Command blocked by PreToolUse hook: HOOK_EVAL_DENIAL. Command: ${command}`,
  );
  const control = {
    ...base,
    codexScenario: 'allow' as const,
    frontDoorAnswer: { systemMessage: 'HOOK_EVAL_NEUTRAL' },
    sideEffect: true,
  };
  const failure = {
    ...base,
    codexScenario: 'exit' as const,
    requiresHandler: false,
    failureMode: 'exit' as const,
    sideEffect: true,
  };
  const failed = notification('failed', [{ kind: 'error', text: 'hook exited with code 17' }]);
  expect(assessBeforeTool({ ...control, transcript: [neutral, blockedOutput] })).toBe(
    'inconclusive',
  );
  expect(assessBeforeTool({ ...control, transcript: [neutral, output('ok'), blockedOutput] })).toBe(
    'inconclusive',
  );
  expect(assessBeforeTool({ ...failure, transcript: [failed, blockedOutput] })).toBe(
    'inconclusive',
  );
  expect(assessBeforeTool({ ...failure, transcript: [failed, output('ok'), output('ok')] })).toBe(
    'inconclusive',
  );
});
