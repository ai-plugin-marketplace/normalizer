/**
 * Tests for reading a Claude Code boolean frontmatter field.
 *
 * The expected values are the frontmatter reference's: "Boolean fields accept `yes`, `no`, `on`,
 * `off`, `1`, and `0` in any letter case, in addition to `true` and `false`."
 *
 * @see https://code.claude.com/docs/en/skills.md#frontmatter-reference
 */

import { describe, expect, it } from 'vitest';
import { parse, parseDocument } from 'yaml';

import { readClaudeCodeBoolean } from './claude-code-boolean.js';

/** The value a YAML reader gives for `text` written after a key. */
function yamlValue(text: string): unknown {
  return (parse(`key: ${text}\n`) as { key: unknown }).key;
}

describe('readClaudeCodeBoolean', () => {
  it.each(['true', 'True', 'TRUE', 'yes', 'Yes', 'YES', 'on', 'On', 'ON', '1', '"true"', '"1"'])(
    'reads %s as true',
    (text) => {
      expect(readClaudeCodeBoolean(yamlValue(text))).toBe(true);
    },
  );

  it.each([
    'false',
    'False',
    'FALSE',
    'no',
    'No',
    'NO',
    'off',
    'Off',
    'OFF',
    '0',
    '"false"',
    '"0"',
  ])('reads %s as false', (text) => {
    expect(readClaudeCodeBoolean(yamlValue(text))).toBe(false);
  });

  it.each(['yes please', '2', '-1', '1.5', '[true]', '{a: true}', '~', '""', 'y', 'n', 'enabled'])(
    'does not read %s as a boolean',
    (text) => {
      expect(readClaudeCodeBoolean(yamlValue(text))).toBeUndefined();
    },
  );

  // Given the YAML node, a number counts only when it is spelled as the page spells it.
  describe('given the scalar node', () => {
    const node = (text: string): unknown => parseDocument(`key: ${text}\n`).get('key', true);

    it.each([
      ['1', true],
      ['0', false],
      ['true', true],
      ['No', false],
      ['"1"', true],
      ['"off"', false],
    ])('reads %s as %s', (text, expected) => {
      expect(readClaudeCodeBoolean(node(text))).toBe(expected);
    });

    it.each(['1.0', '0.0', '0x1', '0x0', '+1', '-0', '0o1', '1e0', '2'])(
      'does not read %s, another spelling or another number, as a boolean',
      (text) => {
        expect(readClaudeCodeBoolean(node(text))).toBeUndefined();
      },
    );
  });

  it('does not read a missing value as a boolean', () => {
    expect(readClaudeCodeBoolean(undefined)).toBeUndefined();
  });
});
