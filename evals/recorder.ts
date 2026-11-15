/** Append-only hook observer. Raw stdin is retained even when the host sends invalid JSON. */
import { appendFile } from 'node:fs/promises';
import { isEntrypoint } from './entrypoint.js';

/** Append one JSONL record; the observer emits no host decisions. @internal */
export async function record(file: string, event: string, stdin: string): Promise<void> {
  if (!event) {
    throw new Error('An event name is required');
  }
  await appendFile(file, `${JSON.stringify({ event, ts: new Date().toISOString(), stdin })}\n`, {
    mode: 0o600,
  });
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  const file = process.argv[2];
  const event = process.argv[3];
  if (!file || !event) {
    throw new Error('Usage: recorder <log> <event>');
  }
  let stdin = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    stdin += String(chunk);
  }
  // Redact the only credential this host may receive, even if a tool echoes it into a payload.
  for (const key of ['CODEX_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) {
    const secret = process.env[key];
    if (secret) {
      stdin = stdin.replaceAll(secret, '[REDACTED]');
    }
  }
  await record(file, event, stdin);
}
