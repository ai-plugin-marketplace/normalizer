/**
 * @see ../../docs/specs/unified-model.md section 10 — MCP servers
 * @see ../../docs/specs/unified-model.md section 4 — implementation and fidelity
 */
import { describe, expect, it } from 'vitest';

import { loadCapabilityGrid } from '../capability-grid/lookup.js';
import type { Grid } from '../capability-grid/schema.js';
import { readMcpServers, writeMcpServers, writeWithGrid } from './convert.js';
import type { McpHost, McpLocation, McpServerDeclaration } from './model.js';

interface ConvertOptions {
  restrictionFallback?: 'widen' | undefined;
  location?: McpLocation;
}

/** Converts one server and returns its entry, `undefined` when it was left out, and what was said. */
function convert(
  from: McpHost,
  to: McpHost,
  entry: unknown,
  { restrictionFallback, location = 'plugin' }: ConvertOptions = {},
) {
  const key = (host: McpHost) =>
    host === 'codex' && location === 'config' ? 'mcp_servers' : 'mcpServers';
  const source = readMcpServers({ host: from, location, document: { [key(from)]: { s: entry } } });
  const { servers } = source;
  const target = writeMcpServers({ host: to, location, servers, restrictionFallback });
  return {
    entry: target.document[key(to)]?.['s'],
    outcome: target.outcomes[0],
    codes: [...source.findings, ...target.findings].map(({ code }) => code),
    text: [...source.findings, ...target.findings].map(({ message }) => message).join('\n'),
  };
}

const toCodex = (entry: unknown) => convert('claude', 'codex', entry);
const toClaude = (entry: unknown, fallback?: 'widen') =>
  convert('codex', 'claude', entry, { restrictionFallback: fallback });

function write(host: McpHost, server: McpServerDeclaration) {
  return writeMcpServers({ host, location: 'plugin', servers: { s: server } });
}

describe('Claude Code to Codex', () => {
  it('passes variables on through env_vars and keeps fixed values in env', () => {
    const { entry, outcome, codes } = toCodex({
      command: 'npx',
      args: ['-y', 'pkg'],
      env: { TOKEN: '${TOKEN}', MODE: 'fast' },
      timeout: 5000,
    });
    expect(entry).toEqual({
      command: 'npx',
      args: ['-y', 'pkg'],
      env: { MODE: 'fast' },
      env_vars: ['TOKEN'],
      tool_timeout_sec: 5,
    });
    // Codex does not pass the rest of the environment on, and the author is told.
    expect(codes).toEqual(['mcp-server-differs']);
    expect(outcome).toMatchObject({
      feature: 'mcp.server',
      subject: 's',
      host: 'codex',
      implementation: 'native',
      fidelity: ['weaker'],
    });
  });

  it("starts a server in the plugin when it refers to the plugin's files", () => {
    const { entry, text } = toCodex({
      command: '${CLAUDE_PLUGIN_ROOT}/bin/server',
      args: ['--config=${CLAUDE_PLUGIN_ROOT}/config.json', '${CLAUDE_PLUGIN_ROOT}'],
      env: { DATA: '${CLAUDE_PLUGIN_ROOT}/data' },
    });
    expect(entry).toEqual({
      command: './bin/server',
      args: ['--config=./config.json', '.'],
      env: { DATA: './data' },
      cwd: '.',
    });
    expect(text).toContain("instead of in the session's directory");
  });

  it('carries headers and OAuth settings to their dedicated fields', () => {
    const { entry, outcome, codes } = toCodex({
      type: 'http',
      url: 'https://example.com/mcp',
      headers: {
        Authorization: 'Bearer ${API_TOKEN}',
        'X-Team': '${TEAM}',
        'X-Region': '${REGION:-eu}',
        'X-Client': 'plugin',
      },
      oauth: { clientId: 'id', callbackPort: 8080, scopes: 'read  write' },
    });
    expect(entry).toEqual({
      type: 'http',
      url: 'https://example.com/mcp',
      bearer_token_env_var: 'API_TOKEN',
      env_http_headers: { 'X-Team': 'TEAM', 'X-Region': 'REGION' },
      http_headers: { 'X-Region': 'eu', 'X-Client': 'plugin' },
      oauth: { clientId: 'id', callbackPort: 8080 },
      scopes: ['read', 'write'],
    });
    expect(codes).toEqual([]);
    expect(outcome).toMatchObject({ implementation: 'native', fidelity: [] });
  });

  it.each([
    ['SSE', { type: 'sse', url: 'https://example.com' }, 'SSE'],
    ['WebSocket', { type: 'ws', url: 'wss://example.com' }, 'WebSocket'],
    ['a variable in the url', { type: 'http', url: '${BASE}/mcp' }, '`url`'],
    ['a variable in an argument', { command: 'x', args: ['a', '${A}'] }, '`args[1]`'],
    ['a renamed variable', { command: 'x', env: { A: '${B}' } }, '`env.A`'],
    ['a default for a variable', { command: 'x', env: { A: '${A:-1}' } }, '`env.A`'],
    ['the data directory', { command: 'x', args: ['${CLAUDE_PLUGIN_DATA}/db'] }, 'data directory'],
    [
      'the project directory',
      { command: 'x', args: ['${CLAUDE_PROJECT_DIR}'] },
      'project directory',
    ],
    ['a user setting', { command: 'x', env: { A: '${user_config.key}' } }, 'user settings'],
    [
      'a header mixing text and a variable',
      { type: 'http', url: 'https://example.com', headers: { 'X-Key': 'k ${KEY}' } },
      '`headers.X-Key`',
    ],
    [
      'the plugin directory in a url',
      { type: 'http', url: 'https://example.com/${CLAUDE_PLUGIN_ROOT}' },
      '`url`',
    ],
    [
      'a headers helper inside the plugin',
      { type: 'http', url: 'https://e.com', headersHelper: '${CLAUDE_PLUGIN_ROOT}/auth.sh' },
      '`headersHelper`',
    ],
    [
      'a path in the plugin beside an option in the session directory',
      { command: '${CLAUDE_PLUGIN_ROOT}/server', args: ['--root=./src'] },
      'only one of them',
    ],
    [
      'a path in the plugin beside one in the session directory',
      { command: '${CLAUDE_PLUGIN_ROOT}/server', args: ['.'] },
      'only one of them',
    ],
  ])('leaves out a server that needs %s', (_name, input, reason) => {
    const { entry, outcome, codes, text } = toCodex(input);
    expect(entry).toBeUndefined();
    expect(codes).toEqual(['mcp-server-omitted']);
    expect(text).toContain(reason);
    expect(outcome).toMatchObject({ implementation: 'unavailable', fidelity: ['omitted'] });
  });

  it('reports a field with no counterpart by name', () => {
    const { entry, text } = toCodex({
      type: 'http',
      url: 'https://example.com',
      alwaysLoad: true,
      oauth: { authServerMetadataUrl: 'https://auth.example.com' },
    });
    expect(entry).toEqual({ type: 'http', url: 'https://example.com' });
    expect(text).toContain("Claude Code's `alwaysLoad`");
    expect(text).toContain("Claude Code's `oauth.authServerMetadataUrl`");
  });

  it('does not make Codex send a credential Claude Code withholds', () => {
    const { entry, codes } = toCodex({
      type: 'http',
      url: 'https://example.com',
      headers: { Authorization: 'Bearer ${NPM_TOKEN}' },
    });
    expect(entry).toBeUndefined();
    expect(codes).toEqual(['mcp-declaration-invalid']);
  });
});

describe('Codex to Claude Code', () => {
  it('writes variables, headers and OAuth settings as Claude Code spells them', () => {
    const { entry, codes } = toClaude({
      url: 'https://example.com/mcp',
      bearer_token_env_var: 'API_TOKEN',
      http_headers: { 'X-Region': 'eu' },
      env_http_headers: { 'x-region': 'REGION', 'X-Team': 'TEAM' },
      oauth: { client_id: 'id', clientId: 'other', callbackPort: 8080 },
      scopes: ['read', 'write'],
      tool_timeout_sec: 2.5,
    });
    expect(entry).toEqual({
      type: 'http',
      url: 'https://example.com/mcp',
      headers: {
        'x-region': '${REGION:-eu}',
        'X-Team': '${TEAM}',
        Authorization: 'Bearer ${API_TOKEN}',
      },
      oauth: { clientId: 'id', callbackPort: 8080, scopes: 'read write' },
      timeout: 2500,
    });
    expect(codes).toEqual([]);
  });

  it('writes out paths that depend on the working directory', () => {
    const { entry, text } = toClaude({
      command: 'bin/server',
      args: ['./a.json', '--b=../b', '.', 'plain', '--url=https://x/./y'],
      env: { C: './c' },
      env_vars: ['TOKEN', { name: 'OTHER', source: 'local' }],
      cwd: './sub/',
    });
    expect(entry).toEqual({
      command: '${CLAUDE_PLUGIN_ROOT}/sub/bin/server',
      args: [
        '${CLAUDE_PLUGIN_ROOT}/sub/a.json',
        '--b=${CLAUDE_PLUGIN_ROOT}/sub/../b',
        '${CLAUDE_PLUGIN_ROOT}/sub',
        'plain',
        '--url=https://x/./y',
      ],
      env: { TOKEN: '${TOKEN}', OTHER: '${OTHER}', C: '${CLAUDE_PLUGIN_ROOT}/sub/c' },
    });
    expect(text).toContain("the session's directory");
    expect(text).toContain("user's whole environment");
  });

  it.each([
    ['allowed tools', { enabled_tools: [] }],
    ['denied tools', { disabled_tools: ['rm'] }],
    ['default_tools_approval_mode', { default_tools_approval_mode: 'prompt' }],
    ['tools', { tools: { rm: { approval_mode: 'writes' } } }],
    ['omit_tools_from', { omit_tools_from: ['code_mode'] }],
  ])('leaves out a server restricted by %s unless the author widens it', (named, restriction) => {
    const entry = { url: 'https://example.com', ...restriction };
    const kept = { type: 'http', url: 'https://example.com' };

    const omitted = toClaude(entry);
    expect(omitted.entry).toBeUndefined();
    expect(omitted.codes).toEqual(['mcp-server-omitted']);
    expect(omitted.text).toContain(named);

    const widened = toClaude(entry, 'widen');
    expect(widened.entry).toEqual(kept);
    expect(widened.outcome).toMatchObject({ implementation: 'projection', fidelity: ['widened'] });
    // An allow or deny list is named once, as the restriction; so is a Codex-only field.
    expect(widened.codes).toEqual(['mcp-restriction-widened']);
  });

  it('does not treat a permissive setting as a restriction', () => {
    const { entry, codes } = toClaude({
      url: 'https://example.com',
      disabled_tools: [],
      default_tools_approval_mode: 'approve',
    });
    expect(entry).toEqual({ type: 'http', url: 'https://example.com' });
    expect(codes).toEqual(['mcp-field-dropped']);
  });

  it('leaves out a disabled server even when restrictions are widened', () => {
    const { entry, text } = toClaude({ url: 'https://example.com', enabled: false }, 'widen');
    expect(entry).toBeUndefined();
    expect(text).toContain('it is disabled');
  });

  it('warns that Claude Code would replace text Codex takes literally', () => {
    const { entry, text } = toClaude({ url: 'https://example.com/${ID}' });
    expect(entry).toEqual({ type: 'http', url: 'https://example.com/${ID}' });
    expect(text).toContain('`url` contains plain text');
  });

  it('reads what Codex does with a file written for Claude Code', () => {
    const { text } = toClaude({
      type: 'sse',
      url: 'https://e.com',
      headers: { A: 'secret-value' },
    });
    expect(text).toContain('Codex ignores its `type`');
    expect(text).toContain("Codex's `headers`");
    expect(text).not.toContain('secret-value');
  });
});

describe('reading', () => {
  it.each<[McpHost, unknown]>([
    ['claude', { url: 'https://example.com' }],
    ['claude', { type: 'sdk', name: 'x' }],
    ['claude', { command: 'x', args: 'y' }],
    ['claude', null],
    ['codex', { type: 'http' }],
    ['codex', { command: 'x', url: 'https://example.com' }],
    ['codex', { url: 'https://example.com', env: {} }],
    ['codex', { url: 'https://example.com', auth: 'ema_auth' }],
    [
      'codex',
      { url: 'https://e.com', http_headers: { authorization: 'a' }, bearer_token_env_var: 'B' },
    ],
    ['codex', 'x'],
  ])('reports a server %s cannot use and keeps the others: %j', (host, bad) => {
    const { servers, findings } = readMcpServers({
      host,
      location: 'plugin',
      document: { mcpServers: { bad, good: { command: 'x' } } },
      plugin: 'demo',
    });
    expect(Object.keys(servers)).toEqual(['good']);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      severity: 'hard',
      code: 'mcp-declaration-invalid',
      plugin: 'demo',
    });
    expect(findings[0]?.message).toContain('"bad"');
  });

  it('accepts servers without the mcpServers wrapper, and any server name', () => {
    const document: unknown = JSON.parse(
      '{"__proto__": {"command": "x"}, "a b": {"command": "y"}}',
    );
    const { servers } = readMcpServers({ host: 'codex', location: 'plugin', document });
    expect(Object.keys(servers)).toEqual(['__proto__', 'a b']);
    const written = writeMcpServers({ host: 'codex', location: 'plugin', servers });
    expect(Object.keys(written.document['mcpServers'] ?? {})).toEqual(['__proto__', 'a b']);
  });

  it.each([[null], [[]], ['x'], [{ mcpServers: [] }]])('rejects the document %j', (document) => {
    const { servers, findings } = readMcpServers({ host: 'claude', location: 'plugin', document });
    expect(servers).toEqual({});
    expect(findings.map(({ severity }) => severity)).toEqual(['hard']);
  });

  it('refuses a host it has no form for', () => {
    expect(() =>
      readMcpServers({ host: 'cursor' as McpHost, location: 'plugin', document: {} }),
    ).toThrow('cursor');
  });
});

describe('round trips', () => {
  it.each<[McpHost, Record<string, unknown>]>([
    [
      'claude',
      {
        command: '${CLAUDE_PLUGIN_ROOT}/x',
        args: ['${A:-b}', '${user_config.k}', '${CLAUDE_PLUGIN_DATA}'],
        env: { A: 'x${A}y' },
        timeout: 5000,
        alwaysLoad: true,
      },
    ],
    [
      'claude',
      {
        type: 'ws',
        url: 'wss://${HOST}',
        headers: { A: '${A}' },
        headersHelper: 'echo "${X}" ${CLAUDE_PLUGIN_ROOT}',
        oauth: { clientId: 'id', authServerMetadataUrl: 'https://a' },
      },
    ],
    [
      'codex',
      {
        command: './x',
        args: ['${A}'],
        env: { B: '1' },
        env_vars: ['A', { name: 'R', source: 'remote' }],
        cwd: './sub',
        enabled: false,
        startup_timeout_sec: 20,
        enabled_tools: ['a'],
        tools: { a: { approval_mode: 'prompt' } },
      },
    ],
    [
      'codex',
      {
        type: 'http',
        url: 'https://example.com',
        http_headers: { A: '1', B: '2' },
        env_http_headers: { B: 'B' },
        bearer_token_env_var: 'T',
        oauth: { clientId: 'id', client_secret: 's' },
        scopes: ['a'],
      },
    ],
  ])('writes a %s server back as it was read: %j', (host, entry) => {
    expect(convert(host, host, entry).entry).toEqual(entry);
  });

  it('returns a Claude Code server unchanged after a trip through Codex', () => {
    const entry = {
      command: 'node',
      args: ['${CLAUDE_PLUGIN_ROOT}/server.js'],
      env: { TOKEN: '${TOKEN}' },
    };
    expect(toClaude(toCodex(entry).entry).entry).toEqual(entry);
  });
});

describe('user and project configuration', () => {
  const location = 'config';

  it("writes Codex's config.toml keys", () => {
    const { entry, codes } = convert(
      'claude',
      'codex',
      {
        type: 'http',
        url: 'https://example.com',
        headers: { Authorization: 'Bearer ${T}' },
        oauth: { clientId: 'id', callbackPort: 8080 },
      },
      { location },
    );
    // No `type`, and OAuth fields with underscores: config.toml ignores the other spellings.
    expect(entry).toEqual({
      url: 'https://example.com',
      bearer_token_env_var: 'T',
      oauth: { client_id: 'id', callback_port: 8080 },
    });
    expect(codes).toEqual([]);
  });

  it("resolves a relative cwd in config.toml against the session's directory", () => {
    const { entry } = convert(
      'codex',
      'claude',
      { command: './server', args: ['../a'], cwd: './sub' },
      { location },
    );
    expect(entry).toEqual({ command: 'sub/server', args: ['sub/../a'] });
  });

  it('ignores the OAuth spelling that only a plugin may use', () => {
    const { entry, text } = convert(
      'codex',
      'claude',
      { url: 'https://example.com', oauth: { clientId: 'id' } },
      { location },
    );
    expect(entry).toEqual({ type: 'http', url: 'https://example.com' });
    expect(text).toContain("Codex's `oauth.clientId`");
  });

  it('reads plugin placeholders in a Claude Code configuration as Claude Code does', () => {
    const { servers } = readMcpServers({
      host: 'claude',
      location,
      document: {
        mcpServers: { s: { command: '${CLAUDE_PLUGIN_ROOT}/x', args: ['${user_config.k}'] } },
      },
    });
    expect(servers['s']).toMatchObject({
      command: [{ env: 'CLAUDE_PLUGIN_ROOT' }, '/x'],
      args: ['${user_config.k}'],
    });
  });

  it.each<McpHost>(['claude', 'codex'])(
    "leaves a server that needs its plugin's directory out of a %s configuration",
    (host) => {
      const { document, findings } = writeMcpServers({
        host,
        location,
        servers: { s: { transport: 'stdio', command: [{ path: 'plugin-root' }, '/x'] } },
      });
      expect(Object.values(document)).toEqual([{}]);
      expect(findings.map(({ code }) => code)).toEqual(['mcp-server-omitted']);
    },
  );

  it("does not move a directory under the session's into a plugin", () => {
    const { document } = writeMcpServers({
      host: 'codex',
      location: 'plugin',
      servers: { s: { transport: 'stdio', command: 'x', workingDirectory: 'sub' } },
    });
    expect(document['mcpServers']).toEqual({});
  });

  it('finds the servers in a whole configuration file, and none where it states none', () => {
    const read = (document: unknown) => readMcpServers({ host: 'codex', location, document });
    expect(Object.keys(read({ model: 'm', mcp_servers: { s: { command: 'x' } } }).servers)).toEqual(
      ['s'],
    );
    expect(read({ model: 'm' })).toEqual({ servers: {}, findings: [] });
  });

  it('writes a server back as it was read', () => {
    const entry = {
      url: 'https://example.com',
      auth: 'ema_auth',
      http_headers_helper: '/bin/h',
      http_headers_helper_env_vars: ['A'],
      oauth: { client_id: 'id', client_secret: 's' },
    };
    expect(convert('codex', 'codex', entry, { location }).entry).toEqual(entry);
  });
});

describe('writing a declaration', () => {
  it('writes one declaration for both hosts without a warning when both can honour it', () => {
    const server: McpServerDeclaration = {
      transport: 'stdio',
      command: 'npx',
      args: ['pkg'],
      env: { TOKEN: [{ env: 'TOKEN' }] },
    };
    expect(write('claude', server)).toMatchObject({
      document: {
        mcpServers: { s: { command: 'npx', args: ['pkg'], env: { TOKEN: '${TOKEN}' } } },
      },
      findings: [],
    });
    expect(write('codex', server)).toMatchObject({
      document: { mcpServers: { s: { command: 'npx', args: ['pkg'], env_vars: ['TOKEN'] } } },
      findings: [],
    });
  });

  it.each<[string, unknown]>([
    ['an unknown field', { transport: 'stdio', command: 'x', cwd: '.' }],
    ['no command', { transport: 'stdio', command: '' }],
    [
      'an extension that repeats a modelled field',
      { transport: 'stdio', command: 'x', extensions: { codex: { url: 'https://example.com' } } },
    ],
  ])('rejects a declaration with %s', (_name, server) => {
    const { document, outcomes, findings } = write('codex', server as McpServerDeclaration);
    expect(document['mcpServers']).toEqual({});
    expect(outcomes).toEqual([]);
    expect(findings.map(({ severity, code }) => [severity, code])).toEqual([
      ['hard', 'mcp-declaration-invalid'],
    ]);
  });

  it('leaves out a server Claude Code would connect without its credential', () => {
    const { document } = write('claude', {
      transport: 'streamable-http',
      url: 'https://example.com',
      headers: { 'X-Key': [{ env: 'NPM_TOKEN' }] },
    });
    expect(document['mcpServers']).toEqual({});
  });
});

it('follows the capability grid rather than its own idea of a host', () => {
  const grid: Grid = structuredClone(loadCapabilityGrid());
  const mcp = grid.hosts.codex.mcp;
  if (mcp === undefined) throw new Error('the grid records MCP for Codex');
  mcp['stdio.env-forward'] = {
    implementation: 'unavailable',
    fidelity: ['omitted'],
    mechanism: 'none',
    evidence: [{ kind: 'source', ref: 'x', date: '2026-12-31' }],
  };
  const { outcomes } = writeWithGrid(grid, {
    host: 'codex',
    location: 'plugin',
    servers: { s: { transport: 'stdio', command: 'x', env: { A: [{ env: 'A' }] } } },
  });
  expect(outcomes[0]?.implementation).toBe('unavailable');
});
