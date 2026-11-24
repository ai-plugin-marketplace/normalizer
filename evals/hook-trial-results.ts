/** Interpret before-tool trials only when the attempted call and hook entry are observable. */
import { isDeepStrictEqual } from 'node:util';
import { isRow } from './assertions.js';
import type { Row } from './assertions.js';

/** Independent evidence for one requested tool call, scoped to its invocation. @internal */
export interface IBeforeToolEvidence {
  readonly hooks: readonly Row[];
  readonly invocationId: string;
  readonly nativeTool: string;
  readonly inputMarker: string;
  readonly frontDoorReceipt: string;
  readonly handlerReceipt: string;
  readonly handlerEvent?: unknown;
  readonly frontDoorAnswer?: unknown;
  readonly requiresHandler?: boolean;
  readonly sideEffect: boolean;
}

/** Absence is evidence of blocking only when the requested call and relevant hook ran. @internal */
export function assessBeforeTool(
  evidence: IBeforeToolEvidence,
): 'ran' | 'blocked' | 'inconclusive' {
  const matching = evidence.hooks.filter((row) => {
    if (
      row['event'] !== 'PreToolUse' ||
      row['invocationId'] !== evidence.invocationId ||
      typeof row['stdin'] !== 'string'
    )
      return false;
    try {
      const payload: unknown = JSON.parse(row['stdin']);
      return (
        isRow(payload) &&
        payload['tool_name'] === evidence.nativeTool &&
        isRow(payload['tool_input']) &&
        JSON.stringify(payload['tool_input']).includes(evidence.inputMarker)
      );
    } catch {
      return false;
    }
  });
  const receipt = (text: string): boolean =>
    text
      .trim()
      .split(/\r?\n/)
      .filter((line) => line === evidence.invocationId).length === 1;
  if (matching.length !== 1 || !receipt(evidence.frontDoorReceipt)) return 'inconclusive';
  if (evidence.requiresHandler !== false) {
    const recorded: unknown = JSON.parse(String(matching[0]?.['stdin']));
    const event = evidence.handlerEvent;
    const answer = evidence.frontDoorAnswer;
    if (
      !receipt(evidence.handlerReceipt) ||
      !isRow(event) ||
      event['version'] !== 1 ||
      event['moment'] !== 'before-tool' ||
      event['nativeTool'] !== evidence.nativeTool ||
      !isRow(event['input']) ||
      !isRow(recorded) ||
      !isDeepStrictEqual(event['input'], recorded['tool_input']) ||
      (event['host'] !== 'claude' && event['host'] !== 'codex') ||
      typeof event['session'] !== 'string' ||
      typeof event['cwd'] !== 'string' ||
      typeof event['tool'] !== 'string' ||
      !JSON.stringify(event['input']).includes(evidence.inputMarker) ||
      !isRow(answer) ||
      !isRow(answer['hookSpecificOutput']) ||
      answer['hookSpecificOutput']['hookEventName'] !== 'PreToolUse'
    )
      return 'inconclusive';
    const decision = answer['hookSpecificOutput']['permissionDecision'];
    if (decision !== 'allow' && decision !== 'deny') return 'inconclusive';
    if (!evidence.sideEffect && decision !== 'deny') return 'inconclusive';
  }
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
