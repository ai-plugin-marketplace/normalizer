/** Evaluations can compare hosts while keeping unavailable fixtures explicitly pending.
 * @see https://github.com/ai-plugin-marketplace/normalizer/blob/spec-unified-model/docs/specs/unified-model.md#8-evaluations-required-before-defaults-are-set */
import { expect, it } from 'vitest';
import { loadManifest, validateManifest } from './manifest.js';

it.each([
  [1, { claude: { ready: 0, pending: 0 }, codex: { ready: 46, pending: 0 } }],
  [2, { claude: { ready: 6, pending: 0 }, codex: { ready: 0, pending: 0 } }],
  [4, { claude: { ready: 80, pending: 0 }, codex: { ready: 0, pending: 40 } }],
  [5, { claude: { ready: 20, pending: 0 }, codex: { ready: 0, pending: 20 } }],
  [11, { claude: { ready: 0, pending: 0 }, codex: { ready: 10, pending: 0 } }],
] as const)(
  'evaluation %i declares exact per-host ready and pending totals',
  async (id, expected) => {
    const manifest = await loadManifest(
      new URL(`./manifests/${String(id)}.json`, import.meta.url).pathname,
    );
    const totals = { claude: { ready: 0, pending: 0 }, codex: { ready: 0, pending: 0 } };
    for (const arm of manifest.arms) {
      if (arm.status === 'ready') {
        totals[arm.host].ready += arm.n * arm.prompts.length;
      } else {
        totals[arm.host].pending += arm.plannedTrials;
        expect(arm).not.toHaveProperty('fixture');
      }
    }
    expect(totals).toEqual(expected);
    expect(manifest).not.toHaveProperty('host');
  },
);
it('permits evaluation 4 and 5 ready arms for either supported host without identity collisions', async () => {
  for (const id of [4, 5]) {
    const manifest = await loadManifest(
      new URL(`./manifests/${String(id)}.json`, import.meta.url).pathname,
    );
    const first = manifest.arms.find((arm) => arm.status === 'ready');
    if (!first) {
      throw new Error('Missing ready arm');
    }
    expect(() =>
      validateManifest({ ...manifest, arms: [first, { ...first, host: 'codex' }] }),
    ).not.toThrow();
    expect(() => validateManifest({ ...manifest, arms: [first, first] })).toThrow(/Duplicate/);
  }
});
