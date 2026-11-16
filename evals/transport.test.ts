/** Local subprocess tests exercise time and output bounds without invoking a host CLI.
 * @see https://nodejs.org/api/child_process.html#child_processspawncommand-args-options */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { executeProcess, redact } from './transport.js';
it('captures stdout and stderr without invoking a shell', async () => {
  const result = await executeProcess(
    process.execPath,
    ['-e', 'process.stdout.write("ok"); process.stderr.write("problem")'],
    { cwd: process.cwd(), env: {}, timeoutMs: 1000 },
  );
  expect(result.stdout).toBe('ok');
  expect(result.stderr).toBe('problem');
  expect(result.exitCode).toBe(0);
});
it('terminates a stalled process and reports the timeout', async () => {
  const result = await executeProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    cwd: process.cwd(),
    env: {},
    timeoutMs: 50,
  });
  expect(result.timedOut).toBe(true);
  expect(result.exitCode).toBeNull();
});
it('redacts complete secrets before serialization', () => {
  expect(redact('prefix abc-secret suffix', ['abc-secret'])).toBe('prefix [REDACTED] suffix');
});
it('reports missing executables as failed starts', async () => {
  await expect(
    executeProcess('/nonexistent/evaluation-host', [], {
      cwd: process.cwd(),
      env: {},
      timeoutMs: 100,
    }),
  ).rejects.toThrow(/start/);
});
it('preserves UTF-8 code points split across stream chunks', async () => {
  const result = await executeProcess(
    process.execPath,
    [
      '-e',
      'process.stdout.write(Buffer.from([0xe2])); setTimeout(() => process.stdout.write(Buffer.from([0x82, 0xac])), 20)',
    ],
    { cwd: process.cwd(), env: {}, timeoutMs: 1000 },
  );
  expect(result.stdout).toBe('€');
});

it('delivers all context payload bytes on stdin without putting them in argv', async () => {
  const payload = await readFile(
    new URL('./fixtures/2/dynamic/workspace/filler.txt', import.meta.url),
    'utf8',
  );
  expect(Buffer.byteLength(payload)).toBe(143000);
  const result = await executeProcess(
    process.execPath,
    [
      '-e',
      `
    const crypto = require('node:crypto');
    const chunks = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => {
      const input = Buffer.concat(chunks);
      process.stdout.write(JSON.stringify({ bytes: input.length, sha256: crypto.createHash('sha256').update(input).digest('hex'), arguments: process.argv.slice(1) }));
    });
  `,
    ],
    { cwd: process.cwd(), env: {}, timeoutMs: 1000, stdin: payload },
  );
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    bytes: Buffer.byteLength(payload),
    sha256: createHash('sha256').update(payload).digest('hex'),
    arguments: [],
  });
});

it('bounds the lifetime of a child that never consumes its input', async () => {
  const result = await executeProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    cwd: process.cwd(),
    env: {},
    timeoutMs: 50,
    stdin: 'x'.repeat(1024 * 1024),
  });
  expect(result.timedOut).toBe(true);
});

it('retains failed-child diagnostics when the input pipe closes early', async () => {
  const result = await executeProcess(
    process.execPath,
    ['-e', 'process.stderr.write("rejected input"); process.exit(2)'],
    {
      cwd: process.cwd(),
      env: {},
      timeoutMs: 1000,
      stdin: 'x'.repeat(1024 * 1024),
    },
  );
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toBe('rejected input');
});
it('rejects a successful exit that breaks the input pipe before delivery', async () => {
  await expect(
    executeProcess(process.execPath, ['-e', 'process.exit(0)'], {
      cwd: process.cwd(),
      env: {},
      timeoutMs: 1000,
      stdin: 'x'.repeat(1024 * 1024),
    }),
  ).rejects.toThrow(/deliver subprocess input/);
});
