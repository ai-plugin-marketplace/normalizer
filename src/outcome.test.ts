/**
 * Tests for the outcome vocabulary.
 *
 * @see ../docs/specs/unified-model.md section 4 — the Fidelity table lists stricter, weaker, late,
 *   widened and omitted. The Implementation values are checked at the type level in
 *   `test/public-types.test.ts`.
 */

import { describe, expect, it } from 'vitest';

import { FIDELITY_OUTCOMES } from './outcome.js';

describe('FIDELITY_OUTCOMES', () => {
  it('lists every value of the §4 Fidelity table, and nothing else', () => {
    expect([...FIDELITY_OUTCOMES].sort()).toEqual(
      ['late', 'omitted', 'stricter', 'weaker', 'widened'].sort(),
    );
  });
});
