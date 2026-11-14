/** Selection requires tool evidence; prompt text is never selection evidence.
 * @see https://code.claude.com/docs/en/agent-sdk/typescript.md
 * @see https://developers.openai.com/codex/noninteractive.md
 * @see https://github.com/openai/codex/blob/main/sdk/typescript/src/items.ts
 * @see https://developers.openai.com/codex/hooks.md */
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
        { type: 'tool_use', name: 'Skill', input: { skill: 'fixture:release-notes' } },
        { type: 'tool_use', name: 'Read', input: { file_path: '/project/references/auth.md' } },
        { type: 'text', text: 'CANARY_AUTH' },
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
