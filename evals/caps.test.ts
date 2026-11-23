/** The policy file accepts each host's approved ceiling and rejects higher limits. */
import { expect, it, vi } from 'vitest';
import { readLimits } from './caps.js';

const policy = vi.hoisted(() => ({ text: '' }));
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  readFile: () => Promise.resolve(policy.text),
}));

it.each([
  { claude: 130, codex: 200, accepted: true },
  { claude: 130, codex: 201, accepted: false },
  { claude: 131, codex: 200, accepted: false },
])(
  'enforces host ceilings for Claude $claude and Codex $codex',
  async ({ claude, codex, accepted }) => {
    policy.text = JSON.stringify({
      claude: { cap: claude, timeoutMs: 600000, budgetUsd: 0.5 },
      codex: { cap: codex, timeoutMs: 600000 },
    });
    if (accepted) {
      await expect(readLimits()).resolves.toMatchObject({
        claude: { cap: claude },
        codex: { cap: codex },
      });
    } else {
      await expect(readLimits()).rejects.toThrow();
    }
  },
);
