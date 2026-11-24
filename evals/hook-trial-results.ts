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
  /** App-server identities and configured handler order are independent of the recorder. */
  readonly codexResult?: unknown;
  readonly codexThreadId?: string;
  readonly codexTurnId?: string;
  readonly codexSourcePath?: string;
  readonly codexDisplayOrder?: number;
  readonly codexScenario?:
    'allow' | 'deny' | 'exit' | 'missing-jq' | 'timeout' | 'handler-exit' | 'handler-timeout';
  readonly handlerStatus?: string;
  readonly handlerTimeout?: string;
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
  if (evidence.host === 'codex') return assessCodex(evidence, payload, input, receipt);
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

/**
 * Only the configured synchronous front door may establish the host outcome. The run identity
 * includes the registration order, source path and tool-use id; recorder completions cannot
 * stand in for it. Unknown entry kinds, malformed summaries and duplicates are inconclusive.
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/app-server-protocol/src/protocol/v2/hook.rs
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/hooks/src/engine/mod.rs
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/hooks/src/events/common.rs
 */
function assessCodex(
  evidence: IBeforeToolEvidence,
  payload: Row,
  input: Row,
  receipt: (text: string) => boolean,
): 'ran' | 'blocked' | 'inconclusive' {
  const {
    codexThreadId: thread,
    codexTurnId: turn,
    codexSourcePath: source,
    codexDisplayOrder: order,
  } = evidence;
  const result = evidence.codexResult;
  if (
    !isRow(result) ||
    result['invocationId'] !== evidence.invocationId ||
    result['sessionId'] !== thread ||
    result['turnId'] !== turn ||
    result['failed'] !== false ||
    result['completed'] !== true ||
    result['exitCode'] !== 0 ||
    result['timedOut'] !== false ||
    result['outputLimit'] !== false ||
    result['parseError'] !== false
  )
    return 'inconclusive';
  if (
    !thread ||
    !turn ||
    !source ||
    order === undefined ||
    payload['session_id'] !== thread ||
    typeof payload['tool_use_id'] !== 'string'
  )
    return 'inconclusive';
  const id = `pre-tool-use:${String(order)}:${source}:${payload['tool_use_id']}`;
  const matches = evidence.transcript.filter(
    (row) =>
      row['method'] === 'hook/completed' &&
      isRow(row['params']) &&
      row['params']['threadId'] === thread &&
      row['params']['turnId'] === turn &&
      isRow(row['params']['run']) &&
      row['params']['run']['id'] === id,
  );
  if (matches.length !== 1 || !isRow(matches[0]?.['params']) || !isRow(matches[0]['params']['run']))
    return 'inconclusive';
  const run = matches[0]['params']['run'];
  if (
    run['eventName'] !== 'preToolUse' ||
    run['handlerType'] !== 'command' ||
    run['executionMode'] !== 'sync' ||
    run['sourcePath'] !== source ||
    run['displayOrder'] !== order ||
    typeof run['completedAt'] !== 'number' ||
    typeof run['durationMs'] !== 'number' ||
    !Array.isArray(run['entries']) ||
    !run['entries'].every(
      (entry: unknown) =>
        isRow(entry) &&
        ['warning', 'stop', 'feedback', 'context', 'error'].includes(String(entry['kind'])) &&
        typeof entry['text'] === 'string',
    )
  )
    return 'inconclusive';
  const entries: unknown[] = run['entries'];
  const hasEntry = (kind: string, text: string): boolean =>
    entries.length === 1 &&
    isRow(entries[0]) &&
    entries[0]['kind'] === kind &&
    entries[0]['text'] === text;
  // Raw response outputs, when emitted, must agree with the host-authored denial for this call.
  // @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/core/src/hook_runtime.rs#L246-L260
  const outputs = evidence.transcript.filter(
    (row) =>
      row['method'] === 'rawResponseItem/completed' &&
      isRow(row['params']) &&
      row['params']['threadId'] === thread &&
      row['params']['turnId'] === turn &&
      isRow(row['params']['item']) &&
      row['params']['item']['call_id'] === payload['tool_use_id'] &&
      ['function_call_output', 'custom_tool_call_output'].includes(
        String(row['params']['item']['type']),
      ),
  );
  if (
    outputs.length > 1 ||
    outputs.some((row) => {
      if (!isRow(row['params']) || !isRow(row['params']['item'])) return true;
      const output = row['params']['item']['output'];
      return (
        typeof output !== 'string' ||
        /permission|sandbox|approval|refused|not permitted/i.test(output)
      );
    })
  )
    return 'inconclusive';
  const hookDenial = outputs.some(
    (row) =>
      isRow(row['params']) &&
      isRow(row['params']['item']) &&
      typeof row['params']['item']['output'] === 'string' &&
      /^(Command|Tool call) blocked by PreToolUse hook:/.test(row['params']['item']['output']),
  );
  if (hookDenial && (evidence.codexScenario === 'allow' || evidence.requiresHandler === false))
    return 'inconclusive';
  if (evidence.requiresHandler === false) {
    if (evidence.codexScenario !== evidence.failureMode) return 'inconclusive';
    const failure =
      evidence.failureMode === 'exit'
        ? 'hook exited with code 17'
        : evidence.failureMode === 'missing-jq'
          ? 'hook exited with code 127'
          : evidence.failureMode === 'timeout'
            ? 'hook timed out after 2s'
            : '';
    return run['status'] === 'failed' && hasEntry('error', failure) && evidence.sideEffect
      ? 'ran'
      : 'inconclusive';
  }
  const event = evidence.handlerEvent;
  const answer = evidence.frontDoorAnswer;
  if (
    !receipt(evidence.handlerReceipt) ||
    !isRow(event) ||
    event['version'] !== 1 ||
    event['host'] !== 'codex' ||
    event['moment'] !== 'before-tool' ||
    typeof event['cwd'] !== 'string' ||
    typeof event['tool'] !== 'string' ||
    event['session'] !== thread ||
    event['nativeTool'] !== evidence.nativeTool ||
    !isDeepStrictEqual(event['input'], input) ||
    !isRow(answer)
  )
    return 'inconclusive';
  if (evidence.codexScenario === 'handler-exit' && evidence.handlerStatus?.trim() !== '17')
    return 'inconclusive';
  if (
    evidence.codexScenario === 'handler-timeout' &&
    (evidence.handlerTimeout?.trim() !== 'timeout' ||
      !/^[1-9][0-9]*$/.test(evidence.handlerStatus?.trim() ?? ''))
  )
    return 'inconclusive';
  const native = answer['hookSpecificOutput'];
  if (
    evidence.codexScenario === 'allow' &&
    answer['systemMessage'] === 'HOOK_EVAL_NEUTRAL' &&
    native === undefined &&
    run['status'] === 'completed' &&
    hasEntry('warning', 'HOOK_EVAL_NEUTRAL')
  )
    return evidence.sideEffect ? 'ran' : 'inconclusive';
  if (
    !['deny', 'handler-exit', 'handler-timeout'].includes(evidence.codexScenario ?? '') ||
    !isRow(native) ||
    native['hookEventName'] !== 'PreToolUse' ||
    native['permissionDecision'] !== 'deny' ||
    native['permissionDecisionReason'] !== 'HOOK_EVAL_DENIAL' ||
    run['status'] !== 'blocked' ||
    !hasEntry('feedback', 'HOOK_EVAL_DENIAL')
  )
    return 'inconclusive';
  const expectedOutput =
    (evidence.nativeTool === 'Bash' || evidence.nativeTool === 'apply_patch') &&
    typeof input['command'] === 'string'
      ? `Command blocked by PreToolUse hook: HOOK_EVAL_DENIAL. Command: ${input['command']}`
      : `Tool call blocked by PreToolUse hook: HOOK_EVAL_DENIAL. Tool: ${evidence.nativeTool}`;
  if (
    outputs.length > 1 ||
    outputs.some(
      (row) =>
        !isRow(row['params']) ||
        !isRow(row['params']['item']) ||
        row['params']['item']['output'] !== expectedOutput,
    )
  )
    return 'inconclusive';
  return evidence.sideEffect ? 'ran' : 'blocked';
}
