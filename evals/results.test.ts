/** Host provenance must distinguish requested selectors from resolved identifiers.
 * @see https://code.claude.com/docs/en/headless.md
 * @see https://developers.openai.com/codex/noninteractive.md
 * @see https://developers.openai.com/codex/hooks.md */
import { expect, it } from 'vitest';
import { parseJsonl } from './assertions.js';
import { transcriptMetadata } from './results.js';
it('records the Claude init model and session id and requires successful completion', () => {
  // Hand-written init/result events: https://code.claude.com/docs/en/headless.md
  const rows = parseJsonl(
    '{"type":"system","subtype":"init","model":"resolved-choice","session_id":"session-a"}\n{"type":"result","is_error":false,"result":"ok"}',
  );
  expect(transcriptMetadata('claude', 'requested-choice', rows, [])).toEqual({
    modelId: 'resolved-choice',
    modelIdSource: 'host',
    sessionId: 'session-a',
    completed: true,
    failed: false,
  });
});
it('uses the active Codex model from recorder stdin when present', () => {
  // Hand-written thread/turn events: https://developers.openai.com/codex/noninteractive.md
  const rows = parseJsonl(
    '{"type":"thread.started","thread_id":"thread-a"}\n{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":2}}',
  );
  // Hand-written common hook model field: https://developers.openai.com/codex/hooks.md#common-input-fields
  const hooks = parseJsonl(
    '{"event":"SessionStart","ts":"2026-01-01T00:00:00Z","stdin":"{\\"model\\":\\"resolved-choice\\"}"}',
  );
  expect(transcriptMetadata('codex', 'requested-choice', rows, hooks)).toEqual({
    modelId: 'resolved-choice',
    modelIdSource: 'host',
    sessionId: 'thread-a',
    completed: true,
    failed: false,
  });
});
it('does not invent resolved provenance, completion or success from missing evidence', () => {
  expect(transcriptMetadata('codex', 'requested-choice', [], [])).toEqual({
    modelId: 'requested-choice',
    modelIdSource: 'requested',
    completed: false,
    failed: false,
  });
  // Hand-written failed turn: https://developers.openai.com/codex/noninteractive.md
  expect(
    transcriptMetadata(
      'codex',
      'requested-choice',
      parseJsonl('{"type":"turn.failed","error":{"message":"failure"}}'),
      [],
    ).failed,
  ).toBe(true);
  // Hand-written error result: https://code.claude.com/docs/en/headless.md
  expect(
    transcriptMetadata(
      'claude',
      'requested-choice',
      parseJsonl('{"type":"result","is_error":true}'),
      [],
    ).failed,
  ).toBe(true);
});
