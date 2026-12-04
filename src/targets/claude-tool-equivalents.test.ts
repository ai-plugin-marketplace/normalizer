/**
 * Tests for the shared Claude tool → host tool table and the per-host columns read from it.
 *
 * @see https://cursor.com/docs/hooks.md — Cursor tool types (`Shell`, `Read`, `Write`, …)
 */

import { describe, expect, expectTypeOf, it } from 'vitest';

import { claudeToolTableFor } from './claude-tool-equivalents.js';

describe('claudeToolTableFor', () => {
  it("reads one host's column, leaving out Claude tools it has no equivalent for", () => {
    expect(claudeToolTableFor('cursor')).toStrictEqual({
      Read: 'Read',
      Write: 'Write',
      Edit: 'Edit',
      Grep: 'Grep',
      Bash: 'Shell',
    });
  });

  it('returns a frozen table', () => {
    expect(Object.isFrozen(claudeToolTableFor('kiro'))).toBe(true);
  });

  it('lets a host map two Claude tools to one of its own (Kiro: Write and Edit → write)', () => {
    const kiro = claudeToolTableFor('kiro');
    expect(kiro['Write']).toBe('write');
    expect(kiro['Edit']).toBe('write');
  });
});

describe('claudeToolTableFor types', () => {
  it('types a union-typed host with the names of every column it may read', () => {
    const host = 'gemini' as 'cursor' | 'gemini';
    const table = claudeToolTableFor(host);
    expectTypeOf(table).toEqualTypeOf<
      Readonly<
        Record<
          string,
          | 'Read'
          | 'Write'
          | 'Edit'
          | 'Grep'
          | 'Shell'
          | 'read_file'
          | 'write_file'
          | 'replace'
          | 'glob'
          | 'search_file_content'
          | 'run_shell_command'
          | 'activate_skill'
        >
      >
    >();
    // `glob` is in Gemini's column only; the type must still allow it.
    expect(table['Glob']).toBe('glob');
  });
});

describe('Cursor column', () => {
  // The Cursor controller shim inverts this column; two Claude tools sharing one Cursor tool would
  // make the inverse ambiguous.
  it("keeps Cursor's column one-to-one", () => {
    const cursorTools = Object.values(claudeToolTableFor('cursor'));
    expect(new Set(cursorTools).size).toBe(cursorTools.length);
  });
});
