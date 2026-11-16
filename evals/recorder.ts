/** Append-only observation persistence. Hook payloads are redacted; fixture receipts exclude arguments. */
import { appendFile } from 'node:fs/promises';
import { isEntrypoint } from './entrypoint.js';

/** Hook payloads retain host-native semantics without returning decisions. @internal */
export interface IHookObservation {
  readonly event: string;
  readonly stdin: string;
  readonly invocationId: string;
}

/** Fixture execution needs identity and ownership, never arbitrary request data. @internal */
export interface IMcpReceipt {
  readonly tool: string;
  readonly requestId: string | number;
  readonly invocationId: string;
}

/**
 * Sanitize at the single append boundary so imported callers receive the same protection as hooks.
 * Only the declared observation fields reach disk, including when a caller supplies extra fields.
 * @internal
 */
export async function record(
  file: string,
  observation: IHookObservation | IMcpReceipt,
): Promise<void> {
  if (!observation.invocationId) {
    throw new Error('An invocation marker is required');
  }
  if ('event' in observation && !observation.event) {
    throw new Error('An event name is required');
  }
  const fields =
    'event' in observation
      ? { event: observation.event, stdin: observation.stdin }
      : { tool: observation.tool, requestId: observation.requestId };
  const secrets = ['CODEX_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']
    .map((key) => process.env[key])
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  const text = JSON.stringify(
    { ...fields, invocationId: observation.invocationId, ts: new Date().toISOString() },
    (_key: string, value: unknown): unknown => {
      if (typeof value !== 'string') {
        return value;
      }
      let sanitized = value;
      // Hook stdin may itself be JSON. Sanitize its escaped strings before encoding the outer row.
      for (const secret of secrets) {
        sanitized = sanitized.replaceAll(JSON.stringify(secret).slice(1, -1), '[REDACTED]');
        sanitized = sanitized.replaceAll(secret, '[REDACTED]');
      }
      return sanitized;
    },
  );
  await appendFile(file, `${text}\n`, { mode: 0o600 });
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  const file = process.argv[2];
  const event = process.argv[3];
  const invocationId = process.env['EVAL_INVOCATION_ID'];
  if (!file || !event || !invocationId) {
    throw new Error('Usage: recorder <log> <event> with EVAL_INVOCATION_ID');
  }
  let stdin = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    stdin += String(chunk);
  }
  await record(file, { event, stdin, invocationId });
}
