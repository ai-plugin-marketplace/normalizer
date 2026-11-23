/** Refuse a scored prompt until the compaction lifecycle is complete. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRow, parseJsonl } from './assertions.js';
import { codexLifecycleFailure } from './compaction.js';
import { isEntrypoint } from './entrypoint.js';

/** The guard uses invocation markers to separate the pressure and question evidence. @internal */
export function guardCompaction(run: string, invocationId: string): string | undefined {
  const result: unknown = JSON.parse(readFileSync(join(run, 'turn-2/result.json'), 'utf8'));
  if (!isRow(result) || typeof result['invocationId'] !== 'string' || result['failed'] !== false)
    return 'Pressure invocation is not valid';
  const rows = parseJsonl(readFileSync(join(run, 'hooks.jsonl'), 'utf8'));
  const pressure = rows.filter((row) => row['invocationId'] === result['invocationId']);
  const question = rows.filter((row) => row['invocationId'] === invocationId);
  return codexLifecycleFailure(pressure, [
    ...question,
    { event: 'PreModelRequest', stdin: '{"kind":"sampling"}' },
  ]);
}

if (
  isEntrypoint(import.meta.url, process.argv[1]) &&
  process.env['EVAL_COMPACTION_GUARD'] === '1'
) {
  const run = process.env['RUN'];
  const id = process.env['EVAL_INVOCATION_ID'];
  let reason: string | undefined;
  try {
    if (!run || !id) throw new Error('Missing guard configuration');
    reason = guardCompaction(run, id);
    writeFileSync(
      join(run, 'compaction-guard.json'),
      JSON.stringify({ invocationId: id, reason: reason ?? null }),
      { mode: 0o600 },
    );
  } catch {
    reason = 'Compaction guard evidence unavailable';
  }
  if (reason) process.stdout.write(JSON.stringify({ continue: false, stopReason: reason }));
}
