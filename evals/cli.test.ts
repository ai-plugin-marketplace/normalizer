/** Trial preparation must finish before a launch and default to dry-run.
 * @see https://github.com/ai-plugin-marketplace/normalizer/blob/spec-unified-model/docs/specs/unified-model.md#8-evaluations-required-before-defaults-are-set */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { trial } from './cli.js';
it('writes a frozen trial definition and dry-plans all compaction steps', async () => {
  const state = await mkdtemp(join(tmpdir(), 'eval-trial-state-'));
  let root: string | undefined;
  try {
    const result = await trial(['2', 'manual', '0', '0', 'sonnet', '--dry-run'], {}, state);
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
  await expect(trial(['1', 'control', '99', '0', 'test'], {})).rejects.toThrow(/range/);
  await expect(trial(['1', 'control', '0', '0', 'test', '--bad'], {})).rejects.toThrow(/flag/);
});
