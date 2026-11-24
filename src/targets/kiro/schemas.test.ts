/**
 * Tests for Kiro target Zod schemas.
 *
 * Validates `kiroPowerMdFrontmatterSchema`, `kiroMcpConfigSchema`, and
 * `kiroAgentConfigSchema` against realistic inputs derived from the template
 * repository's real plugin examples.
 *
 * @see /plugins/skill-evaluator/POWER.md        (real POWER.md frontmatter example)
 * @see /plugins/skill-evaluator/mcp.json        (real Kiro mcp.json example)
 * @see src/build-standalone.ts#buildKiroAgentJson (agent config shape reference)
 * @see docs/specs/architecture.md §9.4, §12.2   (schemaVersion reserved field)
 * @see https://kiro.dev/docs/mcp/configuration/ (Kiro mcp.json: local and remote servers)
 */

import { describe, expect, it } from 'vitest';
import {
  KIRO_TOOL_NAMES,
  kiroAgentConfigSchema,
  kiroMcpConfigSchema,
  kiroPowerMdFrontmatterSchema,
} from './schemas.js';

// ---------------------------------------------------------------------------
// kiroPowerMdFrontmatterSchema
// ---------------------------------------------------------------------------

describe('kiroPowerMdFrontmatterSchema', () => {
  it('accepts realistic POWER.md frontmatter from skill-evaluator', () => {
    const result = kiroPowerMdFrontmatterSchema.safeParse({
      name: 'skill-evaluator',
      description:
        'Evaluate AI skills across model tiers with blind testing and refinement recommendations',
      version: '0.0.1',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.name).toBe('skill-evaluator');
      expect(result.data.version).toBe('0.0.1');
    }
  });

  it('accepts schemaVersion: "0.1.0" per §9.4 reserved field', () => {
    const result = kiroPowerMdFrontmatterSchema.safeParse({
      name: 'my-plugin',
      description: 'A plugin',
      version: '1.0.0',
      schemaVersion: '0.1.0',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.schemaVersion).toBe('0.1.0');
    }
  });

  it('tolerates unknown top-level frontmatter fields (loose schema)', () => {
    const result = kiroPowerMdFrontmatterSchema.safeParse({
      name: 'my-plugin',
      description: 'A plugin',
      version: '1.0.0',
      tags: ['ai', 'tools'],
      homepage: 'https://example.com',
    });
    expect(result.success).toBe(true);
  });

  it('rejects frontmatter missing the required name field', () => {
    const result = kiroPowerMdFrontmatterSchema.safeParse({
      description: 'No name here',
      version: '1.0.0',
    });
    expect(result.success).toBe(false);
  });

  it('rejects frontmatter missing the required description field', () => {
    const result = kiroPowerMdFrontmatterSchema.safeParse({
      name: 'my-plugin',
      version: '1.0.0',
    });
    expect(result.success).toBe(false);
  });

  it('rejects frontmatter missing the required version field', () => {
    const result = kiroPowerMdFrontmatterSchema.safeParse({
      name: 'my-plugin',
      description: 'A plugin',
    });
    expect(result.success).toBe(false);
  });

  it('rejects frontmatter where name is not a string', () => {
    const result = kiroPowerMdFrontmatterSchema.safeParse({
      name: 42,
      description: 'A plugin',
      version: '1.0.0',
    });
    expect(result.success).toBe(false);
  });

  it('rejects frontmatter where version is not a string', () => {
    const result = kiroPowerMdFrontmatterSchema.safeParse({
      name: 'my-plugin',
      description: 'A plugin',
      version: 1,
    });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// kiroMcpConfigSchema
// ---------------------------------------------------------------------------

describe('kiroMcpConfigSchema', () => {
  it('accepts the skill-evaluator mcp.json (empty mcpServers)', () => {
    const result = kiroMcpConfigSchema.safeParse({ mcpServers: {} });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.mcpServers).toEqual({});
    }
  });

  it('accepts a fully-populated mcp.json with server entries', () => {
    const result = kiroMcpConfigSchema.safeParse({
      mcpServers: {
        'my-server': {
          command: 'node',
          args: ['server.js', '--port', '3000'],
          env: { NODE_ENV: 'production' },
        },
        'minimal-server': {
          command: 'python3',
        },
      },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(Object.keys(result.data.mcpServers)).toHaveLength(2);
    }
  });

  it('accepts schemaVersion: "0.1.0" per §9.4 reserved field', () => {
    const result = kiroMcpConfigSchema.safeParse({
      mcpServers: {},
      schemaVersion: '0.1.0',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.schemaVersion).toBe('0.1.0');
    }
  });

  it('rejects a config missing the required mcpServers field', () => {
    const result = kiroMcpConfigSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it('rejects a server entry where command is not a string', () => {
    const result = kiroMcpConfigSchema.safeParse({
      mcpServers: {
        'bad-server': { command: 42 },
      },
    });
    expect(result.success).toBe(false);
  });

  it('rejects unknown top-level fields (strict schema)', () => {
    const result = kiroMcpConfigSchema.safeParse({
      mcpServers: {},
      unknownField: 'should fail',
    });
    expect(result.success).toBe(false);
  });

  it('rejects unknown fields in a server entry (strict server schema)', () => {
    const result = kiroMcpConfigSchema.safeParse({
      mcpServers: {
        'bad-server': {
          command: 'node',
          unknownServerField: 'not allowed',
        },
      },
    });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// kiroMcpConfigSchema — local and remote servers per Kiro's MCP configuration reference
// ---------------------------------------------------------------------------

/** Parses a config holding the single server entry `server` under the name `s`. */
function parseServer(server: unknown) {
  return kiroMcpConfigSchema.safeParse({ mcpServers: { s: server } });
}

describe('kiroMcpConfigSchema server entries (Kiro MCP configuration reference)', () => {
  it('accepts a remote server, which the previous command-only schema rejected (regression)', () => {
    // Kiro docs, "Remote server": `url` is the only required property.
    // The old schema required `command` and rejected `url` as an unknown key.
    const result = parseServer({ url: 'https://api.example.com/mcp' });
    expect(result.success).toBe(true);
  });

  it('accepts the documented remote-with-headers example', () => {
    const result = parseServer({
      url: 'https://api.example.com/mcp',
      headers: { Authorization: 'Bearer ${API_TOKEN}', 'X-Custom-Header': 'value' },
    });
    expect(result.success).toBe(true);
  });

  it('accepts `env` on a remote server (listed in the remote server table)', () => {
    expect(parseServer({ url: 'https://api.example.com/mcp', env: { A: '1' } }).success).toBe(true);
  });

  it('accepts top-level `oauthScopes` and every documented `oauth` property', () => {
    const result = parseServer({
      url: 'https://mcp.example.com/mcp',
      oauthScopes: ['openid', 'email'],
      oauth: {
        clientId: 'my-id',
        clientSecret: 'secret',
        redirectUri: 'http://127.0.0.1:8080/oauth/callback',
        clientMetadataUrl: 'https://apps.example.com/kiro-client.json',
        oauthScopes: ['read:data', 'write:data'],
        mode: 'enterprise',
      },
    });
    expect(result.success).toBe(true);
  });

  it.each(['browser', 'enterprise', 'auto'])('accepts oauth.mode "%s"', (mode) => {
    expect(parseServer({ url: 'https://mcp.example.com/mcp', oauth: { mode } }).success).toBe(true);
  });

  it('accepts the port-only redirect URI form ":7778"', () => {
    const result = parseServer({
      url: 'https://mcp.example.com/mcp',
      oauth: { redirectUri: ':7778' },
    });
    expect(result.success).toBe(true);
  });

  it('accepts an empty `oauthScopes` array (documented fix for scope errors)', () => {
    expect(parseServer({ url: 'https://mcp.example.com/mcp', oauthScopes: [] }).success).toBe(true);
  });

  const sharedOptions: [string, unknown][] = [
    ['disabled', true],
    ['autoApprove', ['*']],
    ['disabledTools', ['delete_file', 'execute_command']],
    ['timeout', 30000],
    ['timeoutMs', 30000],
  ];

  it.each(sharedOptions)('accepts `%s` on a local server', (key, value) => {
    expect(parseServer({ command: 'node', [key]: value }).success).toBe(true);
  });

  it.each(sharedOptions)('accepts `%s` on a remote server', (key, value) => {
    expect(parseServer({ url: 'https://api.example.com/mcp', [key]: value }).success).toBe(true);
  });

  it('accepts the documented structure example with a local and a remote server', () => {
    const result = kiroMcpConfigSchema.safeParse({
      mcpServers: {
        'local-server-name': {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-bravesearch'],
          env: { BRAVE_API_KEY: '${BRAVE_API_KEY}' },
          disabled: false,
          autoApprove: [],
          disabledTools: [],
        },
        'remote-server-name': {
          url: 'https://api.example.com/mcp',
          headers: { Authorization: 'Bearer ${API_TOKEN}' },
          disabled: false,
          autoApprove: [],
          disabledTools: [],
        },
      },
    });
    expect(result.success).toBe(true);
  });

  it('rejects a server with both `command` and `url`', () => {
    expect(parseServer({ command: 'node', url: 'https://api.example.com/mcp' }).success).toBe(
      false,
    );
  });

  it('rejects a server with neither `command` nor `url`', () => {
    expect(parseServer({ args: ['server.js'], disabled: true }).success).toBe(false);
  });

  it('rejects remote-only keys on a local server', () => {
    expect(parseServer({ command: 'node', headers: { A: 'b' } }).success).toBe(false);
    expect(parseServer({ command: 'node', oauth: {} }).success).toBe(false);
    expect(parseServer({ command: 'node', oauthScopes: [] }).success).toBe(false);
  });

  it('rejects `args` on a remote server (local only)', () => {
    expect(parseServer({ url: 'https://api.example.com/mcp', args: ['x'] }).success).toBe(false);
  });

  it('rejects an undocumented key on a remote server', () => {
    expect(parseServer({ url: 'https://api.example.com/mcp', retries: 3 }).success).toBe(false);
  });

  it.each(['type', '$schema', 'cwd'])('rejects the undocumented server key `%s`', (key) => {
    expect(parseServer({ command: 'node', [key]: 'stdio' }).success).toBe(false);
  });

  it('rejects an undocumented key inside `oauth`', () => {
    const result = parseServer({ url: 'https://api.example.com/mcp', oauth: { tenant: 'x' } });
    expect(result.success).toBe(false);
  });

  it('rejects an oauth.mode outside browser, enterprise and auto', () => {
    const result = parseServer({ url: 'https://api.example.com/mcp', oauth: { mode: 'device' } });
    expect(result.success).toBe(false);
  });

  it('rejects a non-boolean `disabled` and a non-numeric `timeout`', () => {
    expect(parseServer({ command: 'node', disabled: 'yes' }).success).toBe(false);
    expect(parseServer({ command: 'node', timeout: '30000' }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// kiroAgentConfigSchema
// ---------------------------------------------------------------------------

/** A minimal valid Kiro agent config matching `buildKiroAgentJson` output shape. */
const VALID_AGENT_CONFIG = {
  name: 'experimenter',
  description: 'Evaluates AI skills and produces a refinement report',
  prompt: 'You are an expert evaluator...',
  mcpServers: {},
  tools: ['read', 'write', 'shell'],
  toolAliases: {},
  allowedTools: [],
  resources: [],
  hooks: {},
  toolsSettings: {},
  includeMcpJson: true,
  model: null,
} as const;

describe('kiroAgentConfigSchema', () => {
  it('accepts a realistic agent config matching buildKiroAgentJson output', () => {
    const result = kiroAgentConfigSchema.safeParse(VALID_AGENT_CONFIG);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.name).toBe('experimenter');
      expect(result.data.includeMcpJson).toBe(true);
      expect(result.data.model).toBeNull();
    }
  });

  it('accepts a config with model set to a string', () => {
    const result = kiroAgentConfigSchema.safeParse({
      ...VALID_AGENT_CONFIG,
      model: 'claude-sonnet-4-6',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.model).toBe('claude-sonnet-4-6');
    }
  });

  it('accepts schemaVersion: "0.1.0" per §9.4 reserved field', () => {
    const result = kiroAgentConfigSchema.safeParse({
      ...VALID_AGENT_CONFIG,
      schemaVersion: '0.1.0',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.schemaVersion).toBe('0.1.0');
    }
  });

  it('does not enforce Kiro tool-name enum on tools (Stage 3 responsibility)', () => {
    // Tool-name validation belongs to Stage 3's transform layer, not this schema.
    const result = kiroAgentConfigSchema.safeParse({
      ...VALID_AGENT_CONFIG,
      tools: ['some_future_tool', 'another_tool'],
    });
    expect(result.success).toBe(true);
  });

  it('rejects a config missing the required name field', () => {
    const { name: _name, ...withoutName } = VALID_AGENT_CONFIG;
    const result = kiroAgentConfigSchema.safeParse(withoutName);
    expect(result.success).toBe(false);
  });

  it('rejects a config missing the required description field', () => {
    const { description: _description, ...withoutDescription } = VALID_AGENT_CONFIG;
    const result = kiroAgentConfigSchema.safeParse(withoutDescription);
    expect(result.success).toBe(false);
  });

  it('rejects a config where includeMcpJson is not a boolean', () => {
    const result = kiroAgentConfigSchema.safeParse({
      ...VALID_AGENT_CONFIG,
      includeMcpJson: 'yes',
    });
    expect(result.success).toBe(false);
  });

  it('rejects unknown top-level fields (strict schema)', () => {
    const result = kiroAgentConfigSchema.safeParse({
      ...VALID_AGENT_CONFIG,
      unexpectedField: 'generator bug',
    });
    expect(result.success).toBe(false);
  });

  it('rejects a config where model is not a string or null', () => {
    const result = kiroAgentConfigSchema.safeParse({
      ...VALID_AGENT_CONFIG,
      model: 42,
    });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// KIRO_TOOL_NAMES regression guard
// ---------------------------------------------------------------------------

describe('KIRO_TOOL_NAMES', () => {
  it('contains exactly the six canonical Kiro CLI tool names', () => {
    // Derived from the CLAUDE_TO_KIRO_TOOLS mapping in build-standalone.ts.
    // This test is a regression guard: if the tool-name table changes, this
    // test will fail and force a deliberate review.
    expect(KIRO_TOOL_NAMES).toHaveLength(6);
    expect(KIRO_TOOL_NAMES).toContain('read');
    expect(KIRO_TOOL_NAMES).toContain('write');
    expect(KIRO_TOOL_NAMES).toContain('grep');
    expect(KIRO_TOOL_NAMES).toContain('glob');
    expect(KIRO_TOOL_NAMES).toContain('shell');
    expect(KIRO_TOOL_NAMES).toContain('delegate');
  });
});
