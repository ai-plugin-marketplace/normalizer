/** Dynamic-context command: each execution leaves an independent token in the trial evidence. */
import { randomBytes } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isEntrypoint } from './entrypoint.js';

/** A fixed canary prefix distinguishes fixture tokens from unrelated transcript text. @internal */
export function makeNonce(): string {
  return `CANARY_DYNAMIC_${randomBytes(16).toString('hex')}`;
}
if (isEntrypoint(import.meta.url, process.argv[1])) {
  const run = process.env['RUN'];
  if (!run) {
    throw new Error('RUN is required');
  }
  const token = makeNonce();
  await appendFile(join(run, 'nonce.log'), `${token}\n`, { mode: 0o600 });
  process.stdout.write(`${token}\n`);
}
