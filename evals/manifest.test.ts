/** Trial counts and criteria are fixed by unified-model evaluations 1, 2, 4, 5, 11.
 * @see https://github.com/ai-plugin-marketplace/normalizer/blob/spec-unified-model/docs/specs/unified-model.md#8-evaluations-required-before-defaults-are-set */
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { loadManifest, validateManifest } from './manifest.js';

it.each([
  [1, 23],
  [2, 6],
  [4, 80],
  [5, 20],
  [11, 10],
])('evaluation %i has exactly %i predeclared trials', async (id, count) => {
  const manifest = await loadManifest(
    new URL(`./manifests/${id.toString()}.json`, import.meta.url).pathname,
  );
  expect(
    manifest.arms.reduce(
      (total, arm) => total + (arm.status === 'ready' ? arm.n * arm.prompts.length : 0),
      0,
    ),
  ).toBe(count);
  expect(manifest.criterion.kind).toBe(id === 2 || id === 11 ? 'conclusive' : 'pass-fail');
});
it('rejects unknown hosts, absent criteria, deferred evaluations, and N/prompt mismatches', async () => {
  const raw: unknown = JSON.parse(
    await readFile(new URL('./manifests/1.json', import.meta.url), 'utf8'),
  );
  const manifest = validateManifest(raw);
  expect(() =>
    validateManifest({ ...manifest, arms: [{ ...manifest.arms[0], host: 'claude.ai' }] }),
  ).toThrow();
  expect(() => validateManifest({ ...manifest, criterion: undefined })).toThrow();
  expect(() => validateManifest({ ...manifest, id: 7 })).toThrow();
  expect(() => validateManifest({ ...manifest, arms: [{ ...manifest.arms[0], n: 0 }] })).toThrow();
  expect(() =>
    validateManifest({ ...manifest, arms: [{ ...manifest.arms[0], fixture: '../escape' }] }),
  ).toThrow();
});

it('refuses context payload paths outside the copied workspace', async () => {
  const manifest = await loadManifest(new URL('./manifests/2.json', import.meta.url).pathname);
  const auto = manifest.arms.find((arm) => arm.id === 'auto');
  expect(() =>
    validateManifest({
      ...manifest,
      arms: [
        { ...auto, steps: [{ prompt: 'READY', resume: true, contextFile: '../outside.txt' }] },
      ],
    }),
  ).toThrow();
});
