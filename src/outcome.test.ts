/**
 * Tests for the outcome vocabulary.
 *
 * @see ../docs/specs/unified-model.md section 4 — the outcome table lists native, stricter, weaker,
 *   late, widened and omitted; `native` describes how a host implements a feature, and the rest are
 *   departures from the author's intent.
 */

import { describe, expect, it } from 'vitest';

import { FIDELITY_OUTCOMES } from './outcome.js';

describe('FIDELITY_OUTCOMES', () => {
  it('lists every departure from intent in the §4 outcome table, and nothing else', () => {
    expect([...FIDELITY_OUTCOMES].sort()).toEqual(
      ['late', 'omitted', 'stricter', 'weaker', 'widened'].sort(),
    );
  });
});
