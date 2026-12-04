/** The grid's hook budgets follow unified-model section 7. */
import { describe, expect, it } from 'vitest';
import { loadCapabilityGrid } from './lookup.js';
import { momentEntrySchema } from './schema.js';

describe('hook limits', () => {
  it('accepts positive finite deadlines and context limits and rejects invalid values', () => {
    const moment = loadCapabilityGrid().hosts['claude-code'].hooks.moments['before-tool'];
    expect(moment).toBeDefined();
    expect(
      momentEntrySchema.safeParse({
        ...moment,
        invocationDeadline: 12,
        contextLimit: { amount: 50, unit: 'code-points' },
      }).success,
    ).toBe(true);
    for (const invocationDeadline of [0, -1, Infinity]) {
      expect(momentEntrySchema.safeParse({ ...moment, invocationDeadline }).success).toBe(false);
    }
    expect(
      momentEntrySchema.safeParse({ ...moment, contextLimit: { amount: 0, unit: 'characters' } })
        .success,
    ).toBe(false);
  });
  it('records documented first-slice budgets with evidence', () => {
    const grid = loadCapabilityGrid();
    for (const host of ['claude-code', 'codex'] as const) {
      for (const moment of ['session-start', 'before-tool'] as const) {
        expect(grid.hosts[host].hooks.moments[moment]).toMatchObject({ invocationDeadline: 600 });
      }
    }
    expect(grid.hosts.codex.hooks.moments['before-tool']?.contextLimit).toEqual({
      amount: 2500,
      unit: 'codex-estimated-tokens',
    });
    expect(grid.hosts['claude-code'].hooks.moments['before-tool']?.contextLimit).toEqual({
      amount: 10000,
      unit: 'code-points',
    });
  });
});
