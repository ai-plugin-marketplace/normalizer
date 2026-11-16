/** The host's fallback boundary is a byte limit on its appended per-user directory. */
import { expect, it } from 'vitest';
import { claudeTempPaths } from './claude-temp.js';

it('accepts the last supported byte and rejects the first fallback byte', () => {
  const suffix = '/claude-501';
  const root = `/${'a'.repeat(44 - suffix.length - 1)}`;
  expect(Buffer.byteLength(claudeTempPaths(root, 501).perUser)).toBe(44);
  expect(() => claudeTempPaths(`${root}a`, 501)).toThrow(/44-byte/);
});
it('counts multibyte characters by encoded length rather than character count', () => {
  expect(() => claudeTempPaths(`/${'é'.repeat(20)}`, 501)).toThrow(/44-byte/);
});
it.each([undefined, '', 'relative/root'])(
  'refuses non-absolute or absent shell temp roots: %s',
  (root) => {
    expect(() => claudeTempPaths(root, 501)).toThrow(/absolute isolated root/);
  },
);
it.each([-1, 1.5])('refuses an unsupported user id: %s', (uid) => {
  expect(() => claudeTempPaths('/tmp/owned', uid)).toThrow(/Unix user id/);
});
