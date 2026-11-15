/** Ordinary checks require explicit opt-in to all real-host acceptance suites.
 * @see https://vitest.dev/config/exclude */
import { expect, it } from 'vitest';
import { liveHostTestExclusions } from './live-host-policy.js';

it.each([undefined, '', '0', 'true'])(
  'excludes live-host suites for LIVE_HOST_TESTS=%s',
  (flag) => {
    expect(liveHostTestExclusions({ LIVE_HOST_TESTS: flag })).toEqual(['**/*.uat.test.ts']);
  },
);
it('keeps the harness execution switch independent of repository UAT discovery', () => {
  expect(liveHostTestExclusions({ EVALS_LIVE: '1' })).toEqual(['**/*.uat.test.ts']);
  expect(liveHostTestExclusions({ LIVE_HOST_TESTS: '1', EVALS_LIVE: '0' })).toEqual([]);
});
