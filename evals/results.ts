/** Extract result provenance from documented host events without inferring missing evidence. */
import { isRow } from './assertions.js';
import type { Row } from './assertions.js';
import type { Host } from './types.js';

/** A requested selector is recorded separately from an identifier observed in a host event. @internal */
export interface ITranscriptMetadata {
  readonly modelId: string;
  readonly modelIdSource: 'host' | 'requested';
  readonly sessionId?: string;
  readonly completed: boolean;
  readonly failed: boolean;
}
/** Successful process exit alone is insufficient: a documented successful end event is required. @internal */
export function transcriptMetadata(
  host: Host,
  requested: string,
  rows: readonly Row[],
  hooks: readonly Row[],
): ITranscriptMetadata {
  let modelId = requested;
  let modelIdSource: 'host' | 'requested' = 'requested';
  let sessionId: string | undefined;
  let completed = false;
  let failed = false;
  for (const row of rows) {
    if (host === 'claude') {
      if (
        row['type'] === 'system' &&
        row['subtype'] === 'init' &&
        typeof row['model'] === 'string'
      ) {
        modelId = row['model'];
        modelIdSource = 'host';
      }
      if (typeof row['session_id'] === 'string') {
        sessionId = row['session_id'];
      }
      if (row['type'] === 'result') {
        completed = true;
        failed ||= row['is_error'] !== false;
      }
    } else {
      if (row['type'] === 'thread.started' && typeof row['thread_id'] === 'string') {
        sessionId = row['thread_id'];
      }
      if (row['type'] === 'turn.completed') {
        completed = true;
      }
      if (row['type'] === 'turn.failed' || row['type'] === 'error') {
        failed = true;
      }
    }
  }
  if (host === 'codex') {
    for (const hook of hooks) {
      if (typeof hook['stdin'] !== 'string') {
        continue;
      }
      try {
        const payload: unknown = JSON.parse(hook['stdin']);
        if (isRow(payload) && typeof payload['model'] === 'string') {
          modelId = payload['model'];
          modelIdSource = 'host';
        }
      } catch {
        /* Invalid payloads remain in recorder evidence and establish no provenance. */
      }
    }
  }
  return { modelId, modelIdSource, ...(sessionId ? { sessionId } : {}), completed, failed };
}
