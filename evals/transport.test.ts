/** Local subprocess tests exercise time and output bounds without invoking a host CLI.
 * @see https://nodejs.org/api/child_process.html#child_processspawncommand-args-options */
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
