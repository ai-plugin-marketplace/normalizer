/**
 * Tests for the lenient reading of the Claude-dialect hooks source (`parseClaudeHooksSource`) and
 * the guard converters use to read it. The strict reading (`parseClaudeHooksYaml`,
 * `claudeHooksFileSchema`) is covered alongside the Claude target, whose hooks file it builds.
 *
 * @see https://code.claude.com/docs/en/hooks — Claude Code hook configuration
 * @see https://yaml.org/spec/1.2.2/ — YAML (an empty document reads as null)
 */

import { describe, expect, it } from 'vitest';

import {
  isObjectValue,
  parseClaudeHooksSource,
  parseClaudeHooksYaml,
} from './claude-hooks-source.js';

describe('parseClaudeHooksSource', () => {
  it('reads a document the strict reading accepts with the same content', () => {
    const source =
      'schemaVersion: "0.1.0"\nhooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: ./guard.sh\n';
    expect(parseClaudeHooksSource(source)).toStrictEqual(parseClaudeHooksYaml(source));
  });

  it('returns content the Claude shape does not allow, unvalidated', () => {
    expect(
      parseClaudeHooksSource(
        'hooks:\n  SessionStart: external\n  Stop:\n    - description: 5\n      hooks: [{ type: command, command: 123 }]\n',
      ),
    ).toStrictEqual({
      hooks: {
        SessionStart: 'external',
        Stop: [{ description: 5, hooks: [{ type: 'command', command: 123 }] }],
      },
    });
  });

  it('reads an empty document as null', () => {
    expect(parseClaudeHooksSource('')).toBeNull();
  });

  it('throws on malformed YAML', () => {
    expect(() => parseClaudeHooksSource(':\n  invalid: [\n  yaml')).toThrow();
  });
});

describe('isObjectValue', () => {
  it('accepts objects and arrays', () => {
    expect(isObjectValue({})).toBe(true);
    expect(isObjectValue([])).toBe(true);
  });

  it('rejects null and primitives', () => {
    expect(isObjectValue(null)).toBe(false);
    expect(isObjectValue(undefined)).toBe(false);
    expect(isObjectValue('hooks')).toBe(false);
    expect(isObjectValue(5)).toBe(false);
  });
});
