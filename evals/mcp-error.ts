/** Minimal stdio MCP fixture. Tool failures are protocol-success responses with isError set. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { isEntrypoint } from './entrypoint.js';
import { isRow } from './assertions.js';
import { assetRoot } from './paths.js';

/** Handle only discovery, initialization and the one deterministic failing tool. @internal */
export async function respond(message: unknown): Promise<unknown> {
  if (!isRow(message) || !('id' in message)) {
    return undefined;
  }
  const base = { jsonrpc: '2.0', id: message['id'] };
  if (message['method'] === 'initialize') {
    const pkg: unknown = JSON.parse(await readFile(join(assetRoot, '../package.json'), 'utf8'));
    if (!isRow(pkg) || typeof pkg['version'] !== 'string') {
      throw new Error('Missing package version');
    }
    if (!isRow(message['params']) || typeof message['params']['protocolVersion'] !== 'string') {
      return { ...base, error: { code: -32602, message: 'protocolVersion is required' } };
    }
    return {
      ...base,
      result: {
        protocolVersion: message['params']['protocolVersion'],
        capabilities: { tools: {} },
        serverInfo: { name: 'evaluation-failure', version: pkg['version'] },
      },
    };
  }
  if (message['method'] === 'ping') {
    return { ...base, result: {} };
  }
  if (message['method'] === 'tools/list') {
    return {
      ...base,
      result: {
        tools: [
          {
            name: 'always_error',
            description: 'Return a deterministic tool error for lifecycle observation.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          },
        ],
      },
    };
  }
  if (
    message['method'] === 'tools/call' &&
    isRow(message['params']) &&
    message['params']['name'] === 'always_error'
  ) {
    return {
      ...base,
      result: {
        content: [{ type: 'text', text: 'CANARY_MCP_ERROR: intentional tool failure' }],
        isError: true,
      },
    };
  }
  return { ...base, error: { code: -32601, message: 'Method not found' } };
}
if (isEntrypoint(import.meta.url, process.argv[1])) {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    try {
      const answer = await respond(JSON.parse(line));
      if (answer !== undefined) {
        process.stdout.write(`${JSON.stringify(answer)}\n`);
      }
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`,
      );
    }
  }
}
