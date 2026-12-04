/**
 * Tests for the lenient reading of the Claude-dialect hooks source (`parseClaudeHooksSource`).
 * The strict reading (`parseClaudeHooksYaml`, `claudeHooksFileSchema`) is covered alongside the
 * Claude target, whose hooks file it builds.
 *
 * @see https://code.claude.com/docs/en/hooks — Claude Code hook configuration
 * @see https://yaml.org/spec/1.2.2/ — YAML (an empty document and an empty key both read as null)
 */

import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import { parseClaudeHooksSource, parseClaudeHooksYaml } from './claude-hooks-source.js';

const yaml = String.raw;

describe('parseClaudeHooksSource', () => {
  it('reads a document the strict reading accepts with the same content', () => {
    const source = yaml`
schemaVersion: "0.1.0"
hooks:
  PreToolUse:
    - matcher: Bash
      description: guard
      hooks:
        - type: command
          command: ./guard.sh
`;
    expect(parseClaudeHooksSource(source)).toStrictEqual(parseClaudeHooksYaml(source));
  });

  it('keeps events, entry types and keys the Claude shape does not define', () => {
    const parsed = parseClaudeHooksSource(yaml`
$schema: https://example.test/hooks.json
hooks:
  BeforeAgent:
    - hooks:
        - type: prompt
          command: ./x.sh
          timeout: 5
`);
    expect(parsed).toStrictEqual({
      $schema: 'https://example.test/hooks.json',
      hooks: {
        BeforeAgent: [{ hooks: [{ type: 'prompt', command: './x.sh', timeout: 5 }] }],
      },
    });
  });

  it('accepts entries with a missing or blank command', () => {
    const parsed = parseClaudeHooksSource(yaml`
hooks:
  Stop:
    - hooks:
        - type: command
        - type: command
          command: "  "
`);
    expect(parsed.hooks?.['Stop']?.[0]?.hooks).toStrictEqual([
      { type: 'command' },
      { type: 'command', command: '  ' },
    ]);
  });

  it('keeps the authored key order', () => {
    const parsed = parseClaudeHooksSource(yaml`
description: top
hooks:
  Stop:
    - hooks:
        - command: ./x.sh
          type: command
      matcher: Read
`);
    expect(Object.keys(parsed)).toStrictEqual(['description', 'hooks']);
    const block = parsed.hooks?.['Stop']?.[0];
    expect(Object.keys(block ?? {})).toStrictEqual(['hooks', 'matcher']);
    expect(Object.keys(block?.hooks?.[0] ?? {})).toStrictEqual(['command', 'type']);
  });

  it('reads an empty document as a source with no hooks', () => {
    expect(parseClaudeHooksSource('')).toStrictEqual({});
  });

  it('accepts YAML keys left empty where a list or map is expected', () => {
    const parsed = parseClaudeHooksSource(yaml`
hooks:
  Stop:
  PostToolUse:
    - matcher: Read
      hooks:
`);
    expect(parsed).toStrictEqual({
      hooks: { Stop: null, PostToolUse: [{ matcher: 'Read', hooks: null }] },
    });
    expect(parseClaudeHooksSource('hooks:\n')).toStrictEqual({ hooks: null });
  });

  it('rejects a document that is not an object', () => {
    expect(() => parseClaudeHooksSource('just a string')).toThrow(ZodError);
    expect(() => parseClaudeHooksSource('- a\n- b\n')).toThrow(ZodError);
  });

  it('rejects an event whose value is not a list of matcher blocks', () => {
    expect(() => parseClaudeHooksSource('hooks:\n  Stop: oops\n')).toThrow(ZodError);
    expect(() => parseClaudeHooksSource('hooks:\n  Stop: [5]\n')).toThrow(ZodError);
  });

  it('rejects a matcher that is not a string', () => {
    expect(() =>
      parseClaudeHooksSource(yaml`
hooks:
  PostToolUse:
    - matcher: 5
      hooks: []
`),
    ).toThrow(ZodError);
  });

  it('throws on malformed YAML', () => {
    expect(() => parseClaudeHooksSource(':\n  invalid: [\n  yaml')).toThrow();
  });
});
