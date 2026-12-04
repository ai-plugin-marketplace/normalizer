/** The policy file accepts each host's approved ceiling and rejects higher limits. */
import { expect, it } from 'vitest';
import { parseLimits, readLimits } from './caps.js';

it.each([
  { claude: 130, codex: 200, accepted: true },
  { claude: 130, codex: 201, accepted: false },
  { claude: 131, codex: 200, accepted: false },
])('enforces host ceilings for Claude $claude and Codex $codex', ({ claude, codex, accepted }) => {
  const text = JSON.stringify({
    claude: { cap: claude, timeoutMs: 600000, budgetUsd: 0.5 },
    codex: { cap: codex, timeoutMs: 600000 },
  });
  if (accepted) {
    expect(parseLimits(text)).toMatchObject({ claude: { cap: claude }, codex: { cap: codex } });
  } else {
    expect(() => parseLimits(text)).toThrow();
  }
});

it('rejects a policy that is not JSON', () => {
  expect(() => parseLimits('{"claude":')).toThrow();
});

it('reads the checked-in policy within the ceilings', async () => {
  await expect(readLimits()).resolves.toMatchObject({
    claude: { cap: expect.any(Number) as number },
    codex: { cap: expect.any(Number) as number },
  });
});
