/** Selection requires tool evidence; prompt text is never selection evidence.
 * @see https://code.claude.com/docs/en/agent-sdk/typescript.md
 * @see https://developers.openai.com/codex/noninteractive.md
 * @see https://github.com/openai/codex/blob/main/sdk/typescript/src/items.ts
 * @see https://developers.openai.com/codex/hooks.md
 * @see https://pubs.opengroup.org/onlinepubs/9799919799/utilities/V3_chap02.html#tag_19_02 */
import { expect, it } from 'vitest';
import {
  parseJsonl,
  skillLoaded,
  fileRead,
  toolCalled,
  eventFired,
  canaryPresent,
} from './assertions.js';

// Hand-written assistant/tool_use example: https://code.claude.com/docs/en/agent-sdk/typescript.md
const claude = parseJsonl(
  JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        {
          type: 'tool_use',
          id: 'skill-1',
          name: 'Skill',
          input: { skill: 'fixture:release-notes' },
        },
        {
          type: 'tool_use',
          id: 'read-1',
          name: 'Read',
          input: { file_path: '/project/references/auth.md' },
        },
        { type: 'text', text: 'CANARY_AUTH' },
      ],
    },
  }) +
    '\n' +
    JSON.stringify({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'skill-1', content: 'skill body' },
          {
            type: 'tool_result',
            tool_use_id: 'read-1',
            is_error: false,
            content: 'reference body',
          },
        ],
      },
    }),
);
// Hand-written command item: https://github.com/openai/codex/blob/main/sdk/typescript/src/items.ts
const codex = parseJsonl(
  JSON.stringify({
    type: 'item.completed',
    item: {
      type: 'command_execution',
      command: 'cat /project/.agents/skills/release-notes/SKILL.md',
      exit_code: 0,
    },
  }),
);
it('detects loaded skills on both hosts, requiring the exact skill name', () => {
  expect(skillLoaded(claude, 'claude', 'release-notes')).toBe(true);
  expect(skillLoaded(codex, 'codex', 'release-notes')).toBe(true);
  expect(skillLoaded(claude, 'claude', 'notes')).toBe(false);
  expect(
    skillLoaded(
      parseJsonl('{"type":"user","text":"use release-notes CANARY_AUTH"}'),
      'claude',
      'release-notes',
    ),
  ).toBe(false);
});
it('matches exact file paths and tool arguments', () => {
  expect(fileRead(claude, 'claude', '/project/references/auth.md')).toBe(true);
  expect(fileRead(claude, 'claude', '/project/references/auth')).toBe(false);
  expect(toolCalled(claude, 'claude', 'Read', { file_path: '/project/references/auth.md' })).toBe(
    true,
  );
  expect(toolCalled(claude, 'claude', 'Read', { file_path: '/wrong' })).toBe(false);
  expect(
    fileRead(
      parseJsonl(
        '{"type":"item.completed","item":{"type":"command_execution","command":"echo cat /secret","exit_code":0}}',
      ),
      'codex',
      '/secret',
    ),
  ).toBe(false);
});
it('finds output canaries without accepting echoed prompts or tool inputs', () => {
  expect(canaryPresent(claude, 'CANARY_AUTH')).toBe(true);
  expect(canaryPresent(parseJsonl('{"type":"user","text":"CANARY_AUTH"}'), 'CANARY_AUTH')).toBe(
    false,
  );
  expect(
    canaryPresent(
      parseJsonl(
        '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"echo CANARY_AUTH"}}]}}',
      ),
      'CANARY_AUTH',
    ),
  ).toBe(false);
});
it('parses recorder events and rejects malformed or non-object JSONL', () => {
  expect(
    eventFired(
      parseJsonl('{"event":"PostToolUse","ts":"2026-01-01T00:00:00Z","stdin":"{}"}'),
      'PostToolUse',
    ),
  ).toBe(true);
  expect(eventFired(claude, 'PostToolUse')).toBe(false);
  expect(() => parseJsonl('garbage')).toThrow();
  expect(() => parseJsonl('[]')).toThrow();
});
it('does not report a failed or help-only cat invocation as a successful skill read', () => {
  // Hand-written failed command item: https://github.com/openai/codex/blob/main/sdk/typescript/src/items.ts
  const failed = parseJsonl(
    '{"type":"item.completed","item":{"type":"command_execution","command":"cat .agents/skills/release-notes/SKILL.md","exit_code":1}}',
  );
  expect(skillLoaded(failed, 'codex', 'release-notes')).toBe(false);
  expect(fileRead(failed, 'codex', '.agents/skills/release-notes/SKILL.md')).toBe(false);
  const help = parseJsonl(
    '{"type":"item.completed","item":{"type":"command_execution","command":"cat --help .agents/skills/release-notes/SKILL.md","exit_code":0}}',
  );
  expect(skillLoaded(help, 'codex', 'release-notes')).toBe(false);
});

/** Hand-written tool_use/tool_result pairs follow the SDK content-block contract.
 * @see https://code.claude.com/docs/en/agent-sdk/typescript.md */
function claudeRequest(
  name: string,
  input: Record<string, unknown>,
  result: 'success' | 'failed' | 'denied' | 'missing' | 'wrong-id' | 'truncated',
) {
  const request = {
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'call-1', name, input }] },
  };
  if (result === 'missing') {
    return [request];
  }
  if (result === 'denied') {
    return [request, { type: 'system', subtype: 'permission_denied' }];
  }
  return [
    request,
    {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: result === 'wrong-id' ? 'other-call' : 'call-1',
            ...(result === 'failed' ? { is_error: true } : {}),
            ...(result === 'truncated'
              ? {}
              : { content: result === 'failed' ? 'File not found' : 'fixture body' }),
          },
        ],
      },
    },
  ];
}
it.each(['failed', 'denied', 'missing', 'wrong-id', 'truncated'] as const)(
  'does not count a %s Claude read or skill load',
  (result) => {
    expect(
      fileRead(
        claudeRequest('Read', { file_path: '/fixture/auth.md' }, result),
        'claude',
        '/fixture/auth.md',
      ),
    ).toBe(false);
    expect(
      fileRead(
        claudeRequest('Bash', { command: 'cat /fixture/auth.md' }, result),
        'claude',
        '/fixture/auth.md',
      ),
    ).toBe(false);
    expect(
      skillLoaded(
        claudeRequest('Skill', { skill: 'fixture:release-notes' }, result),
        'claude',
        'release-notes',
      ),
    ).toBe(false);
  },
);
it('requires a successful result with the same id after the request', () => {
  expect(
    fileRead(
      claudeRequest('Read', { file_path: '/fixture/auth.md' }, 'success'),
      'claude',
      '/fixture/auth.md',
    ),
  ).toBe(true);
  expect(
    fileRead(
      claudeRequest('Bash', { command: 'cat /fixture/auth.md' }, 'success'),
      'claude',
      '/fixture/auth.md',
    ),
  ).toBe(true);
  expect(
    skillLoaded(
      claudeRequest('Skill', { skill: 'fixture:release-notes' }, 'success'),
      'claude',
      'release-notes',
    ),
  ).toBe(true);
  expect(
    fileRead(
      claudeRequest('Read', { file_path: '/fixture/auth.md' }, 'success').reverse(),
      'claude',
      '/fixture/auth.md',
    ),
  ).toBe(false);
  expect(
    toolCalled(
      claudeRequest('Read', { file_path: '/fixture/auth.md' }, 'missing'),
      'claude',
      'Read',
    ),
  ).toBe(true);
});
it('rejects incomplete JSONL rather than treating a partial result as a completed read', () => {
  expect(() =>
    parseJsonl('{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"call-1"'),
  ).toThrow();
});
it.each([
  [
    "cat 'prefix'.agents/skills/release-notes/SKILL.md",
    '.agents/skills/release-notes/SKILL.md',
    false,
  ],
  ["cat '.agents/skills/'release-notes/SKILL.md", '.agents/skills/release-notes/SKILL.md', true],
  ["cat '.agents/skills/release-notes/SKILL.md'", '.agents/skills/release-notes/SKILL.md', true],
  ['cat /fixture/auth\\ guide.md', '/fixture/auth guide.md', true],
  ["cat '/fixture/auth 'guide.md", '/fixture/auth guide.md', true],
  ['cat "/fixture/$HOME/auth.md"', '/fixture/$HOME/auth.md', false],
  ["cat '/fixture/unterminated", '/fixture/unterminated', false],
] as const)('interprets literal POSIX operands in %s', (command, file, expected) => {
  // Hand-written completed command: https://github.com/openai/codex/blob/main/sdk/typescript/src/items.ts
  const rows = [
    { type: 'item.completed', item: { type: 'command_execution', command, exit_code: 0 } },
  ];
  expect(fileRead(rows, 'codex', file)).toBe(expected);
  if (file === '.agents/skills/release-notes/SKILL.md') {
    expect(skillLoaded(rows, 'codex', 'release-notes')).toBe(expected);
  }
});
it.each([
  ['cat prefix\u00a0.agents/skills/release-notes/SKILL.md'],
  ['cat /fixture/decoy.md # .agents/skills/release-notes/SKILL.md'],
])('does not invent a second POSIX operand in %s', (command) => {
  // Hand-written command item: https://github.com/openai/codex/blob/main/sdk/typescript/src/items.ts
  const rows = [
    { type: 'item.completed', item: { type: 'command_execution', command, exit_code: 0 } },
  ];
  expect(skillLoaded(rows, 'codex', 'release-notes')).toBe(false);
  expect(fileRead(rows, 'codex', '.agents/skills/release-notes/SKILL.md')).toBe(false);
});
