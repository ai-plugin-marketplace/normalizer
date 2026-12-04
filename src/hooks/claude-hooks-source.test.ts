/**
 * Tests for the lenient reading of the Claude-dialect hooks source (`parseClaudeHooksSource`,
 * `readClaudeHooksSource`, `copyClaudeHooksSourceAsJson`). The strict reading
 * (`parseClaudeHooksYaml`, `claudeHooksFileSchema`) is covered alongside the Claude target, whose
 * hooks file it builds.
 *
 * @see https://code.claude.com/docs/en/hooks — Claude Code hook configuration
 * @see https://yaml.org/spec/1.2.2/ — YAML (an empty document reads as null; anchors and aliases)
 */

import { describe, expect, expectTypeOf, it } from 'vitest';

import type { ClaudeHooksSource, JsonValue } from './claude-hooks-source.js';
import {
  copyClaudeHooksSourceAsJson,
  parseClaudeHooksSource,
  parseClaudeHooksYaml,
  readClaudeHooksSource,
} from './claude-hooks-source.js';

describe('parseClaudeHooksSource', () => {
  it('keeps the document as written, matching the strict reading for a valid one', () => {
    const yaml =
      'schemaVersion: "0.1.0"\nhooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: ./guard.sh\n';
    expect(parseClaudeHooksSource(yaml).document).toStrictEqual(parseClaudeHooksYaml(yaml));
  });

  it('views the list-valued events, their object blocks and their object entries', () => {
    const source = parseClaudeHooksSource(
      [
        'hooks:',
        '  SessionStart: external',
        '  Stop:',
        '    - 5',
        '    - matcher: Read',
        '      description: 5',
        '      hooks: [null, { type: command, command: 123 }, { command: ./ok.sh }]',
        '    - hooks: oops',
        '',
      ].join('\n'),
    );
    expect(source.events.map(({ name, blocks }) => ({ name, blocks }))).toStrictEqual([
      {
        name: 'Stop',
        blocks: [
          {
            node: {
              matcher: 'Read',
              description: 5,
              hooks: [null, { type: 'command', command: 123 }, { command: './ok.sh' }],
            },
            matcher: 'Read',
            description: 5,
            hooks: [{ type: 'command', command: 123 }, { command: './ok.sh' }],
          },
          { node: { hooks: 'oops' } },
        ],
      },
    ]);
  });

  it('keeps content outside the view in the document', () => {
    const source = parseClaudeHooksSource('hooks:\n  SessionStart: external\n');
    expect(source.events).toStrictEqual([]);
    expect(source.document).toStrictEqual({ hooks: { SessionStart: 'external' } });
  });

  it('views no events when the document or its hooks is not an object', () => {
    expect(parseClaudeHooksSource('').events).toStrictEqual([]);
    expect(parseClaudeHooksSource('').document).toBeNull();
    expect(parseClaudeHooksSource('just a string').events).toStrictEqual([]);
    expect(parseClaudeHooksSource('hooks: abc\n').events).toStrictEqual([]);
  });

  it('throws on malformed YAML', () => {
    expect(() => parseClaudeHooksSource(':\n  invalid: [\n  yaml')).toThrow();
  });
});

describe('readClaudeHooksSource', () => {
  it('views a parsed document without copying it', () => {
    const document = { hooks: { Stop: [{ matcher: 'Read', hooks: [] }] } };
    const [event] = readClaudeHooksSource(document).events;
    expect(event?.blocks[0]?.node).toBe(document.hooks.Stop[0]);
  });
});

describe('copyClaudeHooksSourceAsJson', () => {
  it('views a JSON copy, so editing a node leaves the original unchanged', () => {
    const source = parseClaudeHooksSource(
      'hooks:\n  Stop:\n    - matcher: Read\n      hooks: []\n',
    );
    const copy = copyClaudeHooksSourceAsJson(source);
    const node = copy.events[0]?.blocks[0]?.node;
    if (node !== undefined) node['matcher'] = 'changed';
    expect(copy.document).toStrictEqual({ hooks: { Stop: [{ matcher: 'changed', hooks: [] }] } });
    expect(source.document).toStrictEqual({ hooks: { Stop: [{ matcher: 'Read', hooks: [] }] } });
  });

  it('copies a value reached through a YAML alias separately', () => {
    const source = parseClaudeHooksSource(
      'hooks:\n  Stop:\n    - &block { matcher: Read, hooks: [] }\nexample: *block\n',
    );
    const copy = copyClaudeHooksSourceAsJson(source);
    const node = copy.events[0]?.blocks[0]?.node;
    if (node !== undefined) node['matcher'] = 'changed';
    expect(copy.document).toStrictEqual({
      hooks: { Stop: [{ matcher: 'changed', hooks: [] }] },
      example: { matcher: 'Read', hooks: [] },
    });
  });

  it('types the copied document as JSON', () => {
    expectTypeOf(copyClaudeHooksSourceAsJson(parseClaudeHooksSource(''))).toEqualTypeOf<
      ClaudeHooksSource<JsonValue>
    >();
  });
});

describe('ClaudeHooksSource', () => {
  it('is built only by the reading functions', () => {
    // @ts-expect-error A source carries the brand that only readClaudeHooksSource sets.
    const forged: ClaudeHooksSource = { document: null, events: [] };
    expect(forged.events).toStrictEqual([]);
  });
});
