/** Repository-wide discovery policy for real-host acceptance suites, including the Cursor UAT. */

/**
 * Installing a host executable must never opt ordinary validation into a real session.
 * LIVE_HOST_TESTS=1 includes all *.uat.test.ts suites; individual suites may still have prerequisites.
 * The private harness's EVALS_LIVE switch has no effect on this policy.
 * @internal
 */
export function liveHostTestExclusions(env: NodeJS.ProcessEnv): string[] {
  return env['LIVE_HOST_TESTS'] === '1' ? [] : ['**/*.uat.test.ts'];
}
