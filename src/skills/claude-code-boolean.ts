/**
 * Reading a Claude Code boolean frontmatter field.
 *
 * Claude Code accepts more spellings of a boolean than YAML does: its frontmatter reference says
 * boolean fields accept `yes`, `no`, `on`, `off`, `1` and `0` in any letter case, in addition to
 * `true` and `false`. A YAML reader hands most of those over as a string or a number, so comparing
 * a field with `=== true` misses values that restrict a skill on Claude Code.
 *
 * Every place that asks what a Claude Code boolean key says goes through this reader, so that a
 * key is read the same way when it is compared with a declared audience, when it is carried to
 * another host, and when its removal is weighed.
 *
 * @see https://code.claude.com/docs/en/skills.md#frontmatter-reference
 */

import { isScalar } from 'yaml';

/** The documented spellings, in lower case, and what each one states. */
const SPELLINGS: ReadonlyMap<string, boolean> = new Map([
  ['true', true],
  ['yes', true],
  ['on', true],
  ['1', true],
  ['false', false],
  ['no', false],
  ['off', false],
  ['0', false],
]);

/**
 * What a Claude Code boolean field states: a YAML boolean, or one of the documented spellings as a
 * string in any letter case, or the numbers `1` and `0`. `undefined` for anything else, which
 * Claude Code does not document as a boolean.
 *
 * `value` is the field's YAML scalar node where the caller has one, and otherwise its plain value.
 * Given the node, a number counts only when it is spelled `1` or `0`: other spellings of the same
 * numbers (`1.0`, `0x0`, `+1`, `-0`) are not documented, and reading one of them as "false" would
 * take a value Claude Code may not accept for "no restriction". A plain number carries no
 * spelling, so `1` and `0` are taken by value.
 */
export function readClaudeCodeBoolean(value: unknown): boolean | undefined {
  if (isScalar(value)) {
    if (typeof value.value !== 'number') return readClaudeCodeBoolean(value.value);
    return value.source === '1' ? true : value.source === '0' ? false : undefined;
  }
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : undefined;
  if (typeof value === 'string') return SPELLINGS.get(value.toLowerCase());
  return undefined;
}
