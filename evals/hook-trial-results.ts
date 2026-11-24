/** Interpret before-tool trials only from call-scoped, host-visible evidence. */
import { isDeepStrictEqual } from 'node:util';
import { isRow } from './assertions.js';
import type { Row } from './assertions.js';

/** Inputs and independent observations for a single frozen trial. @internal */
export interface IBeforeToolEvidence {
  readonly host: 'claude' | 'codex';
  readonly hooks: readonly Row[];
  readonly transcript: readonly Row[];
  readonly invocationId: string;
  readonly nativeTool: string;
  readonly expectedInput: Row;
  readonly frontDoorReceipt: string;
  readonly handlerReceipt: string;
  readonly handlerEvent?: unknown;
  readonly frontDoorAnswer?: unknown;
  readonly requiresHandler?: boolean;
  readonly failureMode?: 'exit' | 'missing-jq' | 'timeout';
  readonly sideEffect: boolean;
}

/** A local answer is not proof of delivery; unsupported or ambiguous host evidence is inconclusive. @internal */
export function assessBeforeTool(
  evidence: IBeforeToolEvidence,
): 'ran' | 'blocked' | 'inconclusive' {
  const events = evidence.hooks.filter(
    (row) => row['event'] === 'PreToolUse' && row['invocationId'] === evidence.invocationId,
  );
  if (events.length !== 1 || typeof events[0]?.['stdin'] !== 'string') return 'inconclusive';
  let payload: unknown;
  try {
    payload = JSON.parse(events[0]['stdin']);
  } catch {
    return 'inconclusive';
  }
  if (
    !isRow(payload) ||
    payload['tool_name'] !== evidence.nativeTool ||
    !isRow(payload['tool_input'])
  )
    return 'inconclusive';
  const input = payload['tool_input'];
  // Shell and patch tools may include metadata, but the operation itself must match exactly.
  const expected = evidence.expectedInput;
  if (evidence.nativeTool === 'Bash' || evidence.nativeTool === 'apply_patch') {
    if (typeof expected['command'] !== 'string' || input['command'] !== expected['command'])
      return 'inconclusive';
  } else if (evidence.nativeTool === 'Edit') {
    if (
      input['file_path'] !== expected['file_path'] ||
      input['old_string'] !== expected['old_string'] ||
      input['new_string'] !== expected['new_string'] ||
      (input['replace_all'] !== undefined && input['replace_all'] !== false)
    )
      return 'inconclusive';
  } else if (!isDeepStrictEqual(input, expected)) return 'inconclusive';
  const receipt = (text: string): boolean =>
    text
      .trim()
      .split(/\r?\n/)
      .filter((line) => line === evidence.invocationId).length === 1;
  if (
    !receipt(evidence.frontDoorReceipt) ||
    typeof payload['session_id'] !== 'string' ||
    typeof payload['tool_use_id'] !== 'string'
  )
    return 'inconclusive';
  // Codex exec JSONL does not expose a correlated hook-completion record in its published schema.
  if (evidence.host !== 'claude') return 'inconclusive';
  if (evidence.requiresHandler === false) {
    const failures = evidence.transcript.filter(
      (row) =>
        row['type'] === 'system' &&
        row['subtype'] === 'hook_response' &&
        row['hook_event'] === 'PreToolUse' &&
        row['hook_name'] === `PreToolUse:${evidence.nativeTool}` &&
        row['session_id'] === payload['session_id'] &&
        (row['outcome'] === 'error' || row['outcome'] === 'cancelled') &&
        ((evidence.failureMode === 'exit' && row['exit_code'] === 17) ||
          (evidence.failureMode === 'missing-jq' && row['exit_code'] === 127) ||
          (evidence.failureMode === 'timeout' &&
            typeof row['output'] === 'string' &&
            /timed out/i.test(row['output']))),
    );
    if (failures.length !== 1) return 'inconclusive';
    const results = evidence.transcript.flatMap((row) =>
      row['type'] === 'user' && isRow(row['message']) && Array.isArray(row['message']['content'])
        ? (row['message']['content'] as unknown[]).filter(
            (part: unknown) =>
              isRow(part) &&
              part['type'] === 'tool_result' &&
              part['tool_use_id'] === payload['tool_use_id'],
          )
        : [],
    );
    if (
      results.some(
        (part: unknown) =>
          isRow(part) &&
          typeof part['content'] === 'string' &&
          /permission|sandbox|approval|refused|not permitted/i.test(part['content']),
      )
    )
      return 'inconclusive';
    if (evidence.sideEffect) return 'ran';
    return results.some(
      (part: unknown) =>
        isRow(part) &&
        part['is_error'] === true &&
        typeof part['content'] === 'string' &&
        part['content'].includes('blocking because onFailure is "block"'),
    )
      ? 'blocked'
      : 'inconclusive';
  }
  const event = evidence.handlerEvent;
  const answer = evidence.frontDoorAnswer;
  if (
    !receipt(evidence.handlerReceipt) ||
    !isRow(event) ||
    event['version'] !== 1 ||
    event['host'] !== 'claude-code' ||
    event['moment'] !== 'before-tool' ||
    typeof event['cwd'] !== 'string' ||
    typeof event['tool'] !== 'string' ||
    event['session'] !== payload['session_id'] ||
    event['nativeTool'] !== evidence.nativeTool ||
    !isDeepStrictEqual(event['input'], input) ||
    !isRow(answer)
  )
    return 'inconclusive';
  const response = evidence.transcript.filter(
    (row) =>
      row['type'] === 'system' &&
      row['subtype'] === 'hook_response' &&
      row['hook_event'] === 'PreToolUse' &&
      row['hook_name'] === `PreToolUse:${evidence.nativeTool}` &&
      row['session_id'] === payload['session_id'] &&
      row['outcome'] === 'success' &&
      row['exit_code'] === 0 &&
      typeof row['stdout'] === 'string' &&
      (() => {
        try {
          return isDeepStrictEqual(JSON.parse(row['stdout']), answer);
        } catch {
          return false;
        }
      })(),
  );
  if (response.length !== 1) return 'inconclusive';
  const native = answer['hookSpecificOutput'];
  if (answer['systemMessage'] === 'HOOK_EVAL_NEUTRAL' && native === undefined)
    return evidence.sideEffect ? 'ran' : 'inconclusive';
  if (
    !isRow(native) ||
    native['hookEventName'] !== 'PreToolUse' ||
    native['permissionDecision'] !== 'deny' ||
    native['permissionDecisionReason'] !== 'HOOK_EVAL_DENIAL'
  )
    return 'inconclusive';
  const result = evidence.transcript.some(
    (row) =>
      row['type'] === 'user' &&
      isRow(row['message']) &&
      Array.isArray(row['message']['content']) &&
      row['message']['content'].some(
        (part: unknown) =>
          isRow(part) &&
          part['type'] === 'tool_result' &&
          part['tool_use_id'] === payload['tool_use_id'] &&
          part['is_error'] === true &&
          typeof part['content'] === 'string' &&
          part['content'].includes('HOOK_EVAL_DENIAL'),
      ),
  );
  if (!result) return 'inconclusive';
  return evidence.sideEffect ? 'ran' : 'blocked';
}

/** Observe only the selected trial's owned effect; edit begins with a known baseline. @internal */
export function sideEffectObserved(
  kind: 'shell' | 'file-edit' | 'mcp',
  fileContent: string | undefined,
  receipts: readonly Row[],
  invocationId: string,
): boolean {
  if (kind === 'shell') return fileContent !== undefined;
  if (kind === 'file-edit') return fileContent !== 'before\n';
  return receipts.some(
    (row) =>
      row['invocationId'] === invocationId &&
      row['tool'] === 'always_error' &&
      (typeof row['requestId'] === 'string' || typeof row['requestId'] === 'number'),
  );
}
