/** Ordinary validation must not start host sessions without an explicit live opt-in.
 * @see https://vitest.dev/config/exclude */
import { expect, it } from 'vitest';
import { liveTestExclusions } from './test-policy.js';
it.each([undefined, '', '0', 'true'])('excludes live acceptance suites for %s', (value) => {
  expect(liveTestExclusions(value)).toEqual(['**/*.uat.test.ts']);
});
it('permits live acceptance suites only for EVALS_LIVE=1', () => {
  expect(liveTestExclusions('1')).toEqual([]);
});
