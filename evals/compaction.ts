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

/** One pair must complete after activation invocations and before question sampling; later pairs invalidate the trial. @internal */
export function codexLifecycleFailure(
  pressure: readonly Row[],
  question: readonly Row[],
): string | undefined {
  const marker = pressure.findIndex((row) => row['event'] === 'UserPromptSubmit');
  const sampling = question.findIndex((row) => {
    if (row['event'] !== 'PreModelRequest' || typeof row['stdin'] !== 'string') return false;
    const payload: unknown = JSON.parse(row['stdin']);
    return isRow(payload) && payload['kind'] === 'sampling';
  });
  if (marker < 0 || sampling < 0)
    return 'Compaction boundary lacks pressure input or question sampling evidence';
  const before = [...pressure, ...question.slice(0, sampling)];
  const outside = question.slice(sampling);
  if (compactionFailure(outside, [], { trigger: 'auto', count: 0 }))
    return 'Compaction occurred outside the permitted boundary';
  return compactionFailure(before, [], { trigger: 'auto', count: 1 });
}
