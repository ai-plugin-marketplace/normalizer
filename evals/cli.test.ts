/** Trial preparation must finish before a launch and default to dry-run.
 * @see https://github.com/ai-plugin-marketplace/normalizer/blob/spec-unified-model/docs/specs/unified-model.md#8-evaluations-required-before-defaults-are-set */
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as builder from './builder.js';
import * as transport from './transport.js';
import { trial } from './cli.js';
it('writes a frozen trial definition and dry-plans all compaction steps', async () => {
  const state = await mkdtemp(join(tmpdir(), 'eval-trial-state-'));
  let root: string | undefined;
  try {
    const result = await trial(
      ['2', 'claude', 'manual', '0', '0', 'sonnet', '--dry-run'],
      {},
      state,
    );
    root = result.root;
    const frozen: unknown = JSON.parse(await readFile(join(root, 'run/trial.json'), 'utf8'));
    expect(frozen).toMatchObject({
      evaluation: 2,
      arm: 'manual',
      prompt: 'token-1',
      repetition: 0,
    });
    expect(result.output).toHaveLength(3);
    expect(result.output[1]).toContain('/compact');
    expect(result.output[1]).toContain('--resume');
    await expect(readFile(join(state, 'counts.json'))).rejects.toThrow();
  } finally {
    await rm(state, { recursive: true, force: true });
    if (root) {
      await rm(root, { recursive: true, force: true });
    }
  }
});
it('rejects out-of-range trials and unknown flags before allocating storage', async () => {
  await expect(trial(['1', 'codex', 'control', '99', '0', 'test'], {})).rejects.toThrow(/range/);
  await expect(trial(['1', 'codex', 'control', '0', '0', 'test', '--bad'], {})).rejects.toThrow(
    /flag/,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

it.each([
  ['14', 'claude', 'deny', '0'],
  ['14', 'codex', 'control', '0'],
  ['14', 'claude', 'control', '1'],
  ['14', 'codex', 'deny', '1'],
  ['14', 'claude', 'deny', '2'],
  ['14', 'codex', 'control', '2'],
  ['15', 'claude', 'block', '0'],
  ['15', 'codex', 'default', '0'],
] as const)(
  'supplies the operation without exposing hook names for evaluation %s %s %s prompt %s',
  async (evaluation, host, arm, index) => {
    const runner = await import('./runner.js');
    const spy = vi.spyOn(runner, 'run').mockResolvedValue('dry-plan');
    const result = await trial([evaluation, host, arm, index, '0', 'unused'], {});
    try {
      const record = JSON.parse(await readFile(join(result.root, 'run/trial.json'), 'utf8')) as {
        expected: { nativeTool: string; input: Record<string, string> };
      };
      const prompt = spy.mock.calls[0]?.[0].prompt ?? '';
      expect(prompt).not.toContain('nativeTool');
      expect(prompt).not.toContain(`"nativeTool":"${record.expected.nativeTool}"`);
      for (const value of Object.values(record.expected.input)) {
        expect(prompt).toContain(value);
      }
      if (index === '2') {
        expect(prompt).toContain('always_error');
        expect(prompt).toContain('{}');
      }
      expect(prompt).toContain('exactly once');
      expect(prompt).toMatch(/do not (?:use a shell or )?retry/);
    } finally {
      await rm(result.root, { recursive: true, force: true });
    }
  },
);
it('refuses CLI --execute without EVALS_LIVE before allocating or calling transport', async () => {
  const buildSpy = vi.spyOn(builder, 'buildConsumer');
  const transportSpy = vi
    .spyOn(transport, 'executeProcess')
    .mockRejectedValue(new Error('Transport forbidden in offline guard test'));
  await expect(
    trial(['1', 'codex', 'control', '0', '0', 'test-choice', '--execute'], {
      CODEX_API_KEY: 'synthetic-test-credential',
    }),
  ).rejects.toThrow('Execution requires EVALS_LIVE=1');
  expect(buildSpy).not.toHaveBeenCalled();
  expect(transportSpy).not.toHaveBeenCalled();
});
it('defaults to a dry plan when no mode is supplied, even with a credential present', async () => {
  const spy = vi
    .spyOn(transport, 'executeProcess')
    .mockRejectedValue(new Error('Transport forbidden in offline guard test'));
  const state = await mkdtemp(join(tmpdir(), 'eval-default-state-'));
  let root: string | undefined;
  try {
    const result = await trial(
      ['1', 'codex', 'control', '0', '0', 'test-choice'],
      { CODEX_API_KEY: 'synthetic-test-credential' },
      state,
    );
    root = result.root;
    expect(result.output).toHaveLength(1);
    expect(result.output[0]).toContain('"binary": "codex"');
    expect(spy).not.toHaveBeenCalled();
    await expect(readFile(join(state, 'counts.json'))).rejects.toThrow();
  } finally {
    await rm(state, { recursive: true, force: true });
    if (root) {
      await rm(root, { recursive: true, force: true });
    }
  }
});

it('refuses a pending host arm before allocating a consumer', async () => {
  const spy = vi.spyOn(builder, 'buildConsumer');
  await expect(trial(['4', 'codex', 'table', '0', '0', 'test-choice'], {})).rejects.toThrow(
    'Pending arm codex:table',
  );
  expect(spy).not.toHaveBeenCalled();
});

it.each([
  { index: '2', required: true },
  { index: '0', required: false },
])(
  'requires fixture execution only for the MCP failure prompt $index',
  async ({ index, required }) => {
    const runner = await import('./runner.js');
    const spy = vi.spyOn(runner, 'run').mockResolvedValue('dry-plan');
    const result = await trial(['11', 'codex', 'failures', index, '0', 'unused'], {});
    try {
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({ requireMcpFailure: required }),
        {},
      );
    } finally {
      await rm(result.root, { recursive: true, force: true });
    }
  },
);

it('confines compaction pressure to the middle turn and supplies bounded context without a Read task', async () => {
  const runner = await import('./runner.js');
  const spy = vi.spyOn(runner, 'run').mockResolvedValue('dry-plan');
  const result = await trial(['2', 'claude', 'auto', '0', '0', 'unused'], {});
  try {
    const calls = spy.mock.calls.map(([options]) => options);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toMatchObject({
      requireDynamicActivation: true,
      compaction: { trigger: 'auto', count: 0 },
    });
    expect(calls[0]?.autoCompactPercent).toBeUndefined();
    expect(calls[1]).toMatchObject({
      autoCompactPercent: 50,
      autoCompactWindow: 100000,
      compaction: { trigger: 'auto', count: 1 },
    });
    expect(calls[1]?.prompt.length).toBeGreaterThan(130000);
    expect(calls[1]?.prompt.length).toBeLessThan(200000);
    expect(calls[1]?.prompt).toContain('Reply READY only');
    expect(calls[2]?.autoCompactPercent).toBeUndefined();
    expect(calls[2]?.autoCompactWindow).toBeUndefined();
    expect(calls[2]).toMatchObject({ compaction: { trigger: 'auto', count: 0 } });
  } finally {
    await rm(result.root, { recursive: true, force: true });
  }
});

it('requires dynamic activation in the manual arm before requesting compaction', async () => {
  const runner = await import('./runner.js');
  const spy = vi.spyOn(runner, 'run').mockResolvedValue('dry-plan');
  const result = await trial(['2', 'claude', 'manual', '0', '0', 'unused'], {});
  try {
    expect(spy.mock.calls[0]?.[0].requireDynamicActivation).toBe(true);
  } finally {
    await rm(result.root, { recursive: true, force: true });
  }
});

it('stops before the token question when the compaction turn fails', async () => {
  const runner = await import('./runner.js');
  const build = vi.spyOn(builder, 'buildConsumer');
  const spy = vi
    .spyOn(runner, 'run')
    .mockResolvedValueOnce('session')
    .mockRejectedValueOnce(new Error('Compaction requires exactly one pair'));
  try {
    await expect(trial(['2', 'claude', 'auto', '0', '0', 'unused'], {})).rejects.toThrow(
      /Compaction/,
    );
    expect(spy).toHaveBeenCalledTimes(2);
  } finally {
    const created = build.mock.results[0];
    if (created?.type === 'return') {
      const consumer = await created.value;
      await rm(consumer.root, { recursive: true, force: true });
    }
  }
});

it.each(['manual', 'auto'])(
  'rejects the POSIX-only %s arm before allocation on unsupported platforms',
  async (arm) => {
    const build = vi
      .spyOn(builder, 'buildConsumer')
      .mockRejectedValue(new Error('Allocation must not occur on unsupported platforms'));
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    if (!original) {
      throw new Error('Missing process platform descriptor');
    }
    Object.defineProperty(process, 'platform', { ...original, value: 'win32' });
    try {
      await expect(trial(['2', 'claude', arm, '0', '0', 'unused'], {})).rejects.toThrow(
        'Evaluation 2 requires macOS or Linux',
      );
      expect(build).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, 'platform', original);
    }
  },
);

it.each([false, true])(
  'removes shell scratch after a trial (failure: %s) while retaining evidence',
  async (failed) => {
    const runner = await import('./runner.js');
    const build = vi.spyOn(builder, 'buildConsumer');
    const host = vi.spyOn(runner, 'run');
    if (failed) {
      host.mockRejectedValue(new Error('Synthetic trial failure'));
    } else {
      host.mockResolvedValue('dry-plan');
    }
    try {
      const outcome = trial(['2', 'claude', 'manual', '0', '0', 'unused'], {});
      if (failed) {
        await expect(outcome).rejects.toThrow(/Synthetic trial failure/);
      } else {
        await outcome;
      }
      const created = build.mock.results[0];
      if (created?.type !== 'return') {
        throw new Error('Trial did not allocate a consumer');
      }
      const consumer = await created.value;
      if (!consumer.claudeTemp) {
        throw new Error('Claude trial has no isolated shell scratch');
      }
      await expect(access(consumer.claudeTemp)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(consumer.runDir, 'trial.json'), 'utf8')).toContain(
        'manifestSha256',
      );
    } finally {
      const created = build.mock.results[0];
      if (created?.type === 'return') {
        const consumer = await created.value;
        await rm(consumer.root, { recursive: true, force: true });
      }
    }
  },
);
