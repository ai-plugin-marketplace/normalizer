/** Default validation excludes real-host acceptance suites regardless of installed binaries. */

/** Explicit opt-in is required before ordinary test discovery can include paid host sessions. @internal */
export function liveTestExclusions(liveFlag: string | undefined): string[] {
  return liveFlag === '1' ? [] : ['**/*.uat.test.ts'];
}
