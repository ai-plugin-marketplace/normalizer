/** Compaction experiments require completed lifecycle pairs within one invocation's validated evidence. */
import { isRow } from './assertions.js';
import type { Row } from './assertions.js';

/** Zero guards activation and questions; one guards the intervening compaction turn. @internal */
export interface ICompactionExpectation {
  readonly trigger: 'auto';
  readonly count: number;
}

/** Hook pairs establish completion; extra transcript boundaries independently disqualify a trial. @internal */
export function compactionFailure(
  hooks: readonly Row[],
  transcript: readonly Row[],
  expected: ICompactionExpectation,
): string | undefined {
  const events = hooks.filter(
    (row) => row['event'] === 'PreCompact' || row['event'] === 'PostCompact',
  );
  const boundaries = transcript.filter(
    (row) => row['type'] === 'system' && row['subtype'] === 'compact_boundary',
  );
  if (events.length !== expected.count * 2 || boundaries.length > expected.count) {
    return `Compaction requires exactly ${String(expected.count)} completed ${expected.trigger} lifecycle pair(s)`;
  }
  for (const [index, event] of events.entries()) {
    const payload: unknown =
      typeof event['stdin'] === 'string' ? JSON.parse(event['stdin']) : undefined;
    if (
      event['event'] !== (index % 2 === 0 ? 'PreCompact' : 'PostCompact') ||
      !isRow(payload) ||
      payload['trigger'] !== expected.trigger
    ) {
      return 'Compaction lifecycle order or trigger does not match the experiment';
    }
  }
  return undefined;
}

/** Codex signals completed compaction by starting a compact-source session in the same invocation. @internal */
export function codexCompactionFailure(hooks: readonly Row[], count: number): string | undefined {
  const compact = hooks.filter((row) => {
    if (row['event'] !== 'SessionStart' || typeof row['stdin'] !== 'string') return false;
    const payload: unknown = JSON.parse(row['stdin']);
    return isRow(payload) && payload['source'] === 'compact';
  });
  return compact.length === count
    ? undefined
    : `Compaction requires exactly ${String(count)} compact-source session(s)`;
}
