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
  /** Host-reported failure details, preserved even if the process exits successfully. */
  readonly failureReason?: string;
}

/** Displayed API diagnostics live in assistant text; top-level error values can be codes only. */
function errorDetail(row: Row): string {
  if (typeof row['result'] === 'string' && row['result'].trim()) {
    return row['result'];
  }
  if (
    row['type'] === 'assistant' &&
    isRow(row['message']) &&
    Array.isArray(row['message']['content'])
  ) {
    const text = row['message']['content']
      .filter(
        (part: unknown): part is Row =>
          isRow(part) && part['type'] === 'text' && typeof part['text'] === 'string',
      )
      .map((part) => part['text'])
      .join('\n');
    if (text.trim()) {
      return text;
    }
  }
  return typeof row['error'] === 'string' ? row['error'] : 'Host reported an error';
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
  let failureReason: string | undefined;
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
      // API errors can end the stream before a result, or accompany a nominal success subtype.
      if (
        row['is_api_error_message'] === true ||
        row['terminal_reason'] === 'api_error' ||
        (row['type'] === 'result' && row['is_error'] === true)
      ) {
        failed = true;
        const detail = errorDetail(row);
        const api =
          row['is_api_error_message'] === true ||
          row['terminal_reason'] === 'api_error' ||
          row['api_error_status'] !== undefined;
        const status =
          typeof row['api_error_status'] === 'number' || typeof row['api_error_status'] === 'string'
            ? row['api_error_status']
            : 'unknown';
        const errorType =
          typeof row['api_error_type'] === 'string' ? row['api_error_type'] : 'unknown';
        failureReason = api
          ? `Claude API error ${String(status)} (${errorType}): ${detail}`
          : detail;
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
  return {
    modelId,
    modelIdSource,
    ...(sessionId ? { sessionId } : {}),
    completed,
    failed,
    ...(failureReason ? { failureReason } : {}),
  };
}
