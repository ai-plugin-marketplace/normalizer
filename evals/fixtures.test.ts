/** Fixtures exercise audience, conditional disclosure and dynamic context from unified-model §5.
 * @see https://github.com/ai-plugin-marketplace/normalizer/blob/spec-unified-model/docs/specs/unified-model.md#5-skills
 * @see https://modelcontextprotocol.io/specification/2025-06-18/server/tools */
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { makeNonce } from './nonce.js';
import { respond } from './mcp-error.js';

it('the control and treatment differ only by the invocation policy', async () => {
  const a = await readFile(
    new URL('./fixtures/1/control/skills/release-notes/SKILL.md', import.meta.url),
    'utf8',
  );
  expect(
    await readFile(
      new URL('./fixtures/1/treatment/skills/release-notes/SKILL.md', import.meta.url),
      'utf8',
    ),
  ).toBe(a);
  expect(
    await readFile(
      new URL('./fixtures/1/treatment/skills/release-notes/agents/openai.yaml', import.meta.url),
      'utf8',
    ),
  ).toBe('policy:\n  allow_implicit_invocation: false\n');
});
it('dynamic tokens differ and preserve a fixed canary prefix', () => {
  const first = makeNonce();
  const second = makeNonce();
  expect(first).toMatch(/^CANARY_DYNAMIC_[a-f0-9]{32}$/);
  expect(first).not.toBe(second);
});
it('MCP discovery exposes one failing tool and returns a tool-level error', async () => {
  expect(await respond({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).toEqual({
    jsonrpc: '2.0',
    id: 1,
    result: {
      tools: [
        {
          name: 'always_error',
          description: 'Return a deterministic tool error for lifecycle observation.',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        },
      ],
    },
  });
  expect(
    await respond({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'always_error', arguments: {} },
    }),
  ).toEqual({
    jsonrpc: '2.0',
    id: 2,
    result: {
      content: [{ type: 'text', text: 'CANARY_MCP_ERROR: intentional tool failure' }],
      isError: true,
    },
  });
  expect(await respond({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeUndefined();
  expect(await respond({ jsonrpc: '2.0', id: 3, method: 'unknown' })).toEqual({
    jsonrpc: '2.0',
    id: 3,
    error: { code: -32601, message: 'Method not found' },
  });
});
it('length arms hold the same clauses with the target at opposite ends', async () => {
  const first = await readFile(
    new URL('./fixtures/5/first/skills/acme-guide/SKILL.md', import.meta.url),
    'utf8',
  );
  const last = await readFile(
    new URL('./fixtures/5/last/skills/acme-guide/SKILL.md', import.meta.url),
    'utf8',
  );
  const a = /^description: (.*)$/m.exec(first)?.[1] ?? '';
  const b = /^description: (.*)$/m.exec(last)?.[1] ?? '';
  expect(a.length).toBeGreaterThan(900);
  expect(a.length).toBeLessThanOrEqual(1024);
  expect(a.length).toBe(b.length);
  expect(a.startsWith('Draft release notes')).toBe(true);
  expect(b.endsWith('Draft release notes from supplied changes.')).toBe(true);
});
