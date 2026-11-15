/** Attribute observer output to one invocation before using it for trial gates or provenance. */
import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { isRow } from './assertions.js';
import type { Row } from './assertions.js';
import { hostEvents } from './hooks.js';
import type { Host } from './types.js';

/** Launch identity and wall-clock bounds are independent of untrusted observer rows. @internal */
export interface IInvocationIdentity {
  readonly invocationId: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly project: string;
  readonly sessionId?: string;
}

/** A matching marker and timestamp prevent delayed writers from contributing earlier turns. */
function belongsToInvocation(row: Row, identity: IInvocationIdentity): boolean {
  if (row['invocationId'] !== identity.invocationId || typeof row['ts'] !== 'string') {
    return false;
  }
  const timestamp = Date.parse(row['ts']);
  return (
    Number.isFinite(timestamp) && timestamp >= identity.startedAt && timestamp <= identity.endedAt
  );
}

/** Unresolved or relative names cannot establish the identity of a launched workspace. */
async function canonicalWorkspace(path: unknown): Promise<string> {
  if (typeof path !== 'string' || !isAbsolute(path)) {
    throw new Error('Workspace path must be absolute');
  }
  return realpath(path);
}

/** Native session comparisons require a known transcript counterpart; cwd uses filesystem identity. */
async function matchesPayload(
  payload: unknown,
  identity: IInvocationIdentity,
  project: string,
): Promise<boolean> {
  if (!isRow(payload)) {
    return false;
  }
  if (identity.sessionId !== undefined) {
    for (const key of ['session_id', 'thread_id']) {
      if (
        key in payload &&
        (typeof payload[key] !== 'string' || payload[key] !== identity.sessionId)
      ) {
        return false;
      }
    }
  }
  return !('cwd' in payload) || (await canonicalWorkspace(payload['cwd'])) === project;
}

/** Validated hook rows alone may contribute model provenance. @internal */
export interface IHookEvidence {
  readonly hooks: readonly Row[];
  readonly failureReason?: string;
}

/** Reject foreign observations even when a separate valid observation is also present. @internal */
export async function hookEvidence(
  hooks: readonly Row[],
  host: Host,
  identity: IInvocationIdentity,
  transcript: readonly Row[],
): Promise<IHookEvidence> {
  if (hooks.length === 0) {
    return { hooks: [], failureReason: 'Recorder log missing or empty for this invocation' };
  }
  let project: string;
  try {
    project = await canonicalWorkspace(identity.project);
    // Check transcript paths independently of optional hook cwd fields.
    for (const row of transcript) {
      if (
        ((row['type'] === 'system' && row['subtype'] === 'init') ||
          row['type'] === 'thread.started') &&
        'cwd' in row &&
        (await canonicalWorkspace(row['cwd'])) !== project
      ) {
        return { hooks: [], failureReason: 'Recorder evidence does not belong to this invocation' };
      }
    }
  } catch {
    return {
      hooks: [],
      failureReason: 'Recorder workspace path could not be resolved for this invocation',
    };
  }
  const valid: Row[] = [];
  let unresolvedWorkspace = false;
  for (const row of hooks) {
    if (
      !belongsToInvocation(row, identity) ||
      typeof row['event'] !== 'string' ||
      !hostEvents[host].includes(row['event']) ||
      typeof row['stdin'] !== 'string'
    ) {
      continue;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(row['stdin']);
    } catch {
      continue;
    }
    try {
      if (await matchesPayload(payload, identity, project)) {
        valid.push(row);
      }
    } catch {
      // Failed resolution is an explicit evidence failure, never a fallback to string comparison.
      unresolvedWorkspace = true;
    }
  }
  return {
    hooks: valid,
    ...(unresolvedWorkspace
      ? { failureReason: 'Recorder workspace path could not be resolved for this invocation' }
      : valid.length !== hooks.length
        ? { failureReason: 'Recorder evidence does not belong to this invocation' }
        : {}),
  };
}

/** The known fixture result distinguishes an executed failure from a host-side approval denial. */
function fixtureFailed(row: Row): boolean {
  if (row['type'] !== 'item.completed' || !isRow(row['item'])) {
    return false;
  }
  const item = row['item'];
  return (
    item['type'] === 'mcp_tool_call' &&
    item['server'] === 'failure' &&
    item['tool'] === 'always_error' &&
    item['status'] === 'failed' &&
    isRow(item['result']) &&
    Array.isArray(item['result']['content']) &&
    item['result']['content'].some(
      (part: unknown) =>
        isRow(part) &&
        part['type'] === 'text' &&
        part['text'] === 'CANARY_MCP_ERROR: intentional tool failure',
    )
  );
}

/**
 * Native transcript item ids differ from stdio JSON-RPC ids. Correlate the sole invocation-owned
 * receipt with the sole completed fixture call and its fixed failure payload, rather than equating ids.
 * @internal
 */
export function mcpFailureReason(
  receipts: readonly Row[],
  identity: IInvocationIdentity,
  transcript: readonly Row[],
): string | undefined {
  if (receipts.length === 0) {
    return 'MCP failure tool was never executed; no fixture execution receipt';
  }
  if (
    receipts.some(
      (row) =>
        !belongsToInvocation(row, identity) ||
        row['tool'] !== 'always_error' ||
        !(
          (typeof row['requestId'] === 'string' && row['requestId'].trim()) ||
          (typeof row['requestId'] === 'number' && Number.isSafeInteger(row['requestId']))
        ),
    )
  ) {
    return 'MCP execution receipt does not belong to this invocation';
  }
  const calls = transcript.filter(
    (row) =>
      row['type'] === 'item.completed' &&
      isRow(row['item']) &&
      row['item']['type'] === 'mcp_tool_call' &&
      row['item']['server'] === 'failure' &&
      row['item']['tool'] === 'always_error',
  );
  if (receipts.length !== 1 || calls.length !== 1 || !calls.every(fixtureFailed)) {
    return 'MCP execution receipt does not match the transcript fixture failure';
  }
  return undefined;
}
