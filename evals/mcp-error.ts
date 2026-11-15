/** Minimal stdio MCP fixture. Tool failures are protocol-success responses with isError set. */
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { isEntrypoint } from './entrypoint.js';
import { isRow } from './assertions.js';
import { packageFile } from './paths.js';
import { record } from './recorder.js';

/**
 * Handle discovery, initialization and the deterministic failing tool. An optional receipt path
 * records tool execution independently of host transcripts; discovery produces no receipt.
 * @internal
 */
export async function respond(
  message: unknown,
  receipt?: string,
  invocationId?: string,
): Promise<unknown> {
  if (!isRow(message) || !('id' in message)) {
    return undefined;
  }
  const base = { jsonrpc: '2.0', id: message['id'] };
  if (message['method'] === 'initialize') {
    const pkg: unknown = JSON.parse(await readFile(packageFile, 'utf8'));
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
    // Only receipt of the fixture tool call proves execution; discovery and approval denials do not.
    if (receipt) {
      if (
        !invocationId ||
        (typeof message['id'] !== 'string' && typeof message['id'] !== 'number')
      ) {
        throw new Error('Fixture execution requires an invocation marker and request id');
      }
      await record(receipt, { tool: 'always_error', requestId: message['id'], invocationId });
    }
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
      const answer = await respond(JSON.parse(line), process.argv[2], process.argv[3]);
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
