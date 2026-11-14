/**
 * Manifest and MCP expectations from Agent Plugins 1.0.0, with legacy marketplace coverage.
 * @see https://agent-plugins.org/specification.md
 * @see https://github.com/agentplugins/agent-plugins-spec/blob/v1.0.0/spec/1.0.0.md
 */
import { describe, expect, it } from 'vitest';
import {
  openPluginsManifestSchema,
  openPluginsMarketplaceSchema,
  openPluginsMcpSchema,
} from './schemas.js';

/** Hand-authored minimal manifest from spec 1.0.0 §5.2. */
const manifest = {
  $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
  name: 'example',
};

describe('Agent Plugins manifest', () => {
  // spec 1.0.0 §5.5: the full name grammar includes digits, periods and boundary lengths.
  it.each(['0abc', 'a.b', 'a', 'a'.repeat(64)])('accepts name %s', (name) => {
    expect(openPluginsManifestSchema.safeParse({ ...manifest, name }).success).toBe(true);
  });
  // spec 1.0.0 §5.5: names must satisfy every grammar constraint.
  it.each([
    '',
    'MyPlugin',
    '-start',
    'end-',
    '.start',
    'end.',
    'a--b',
    'a..b',
    'has space',
    'a'.repeat(65),
  ])('rejects name %s', (name) => {
    expect(openPluginsManifestSchema.safeParse({ ...manifest, name }).success).toBe(false);
  });
  // spec 1.0.0 §5.3: both required fields must have the right type and canonical value.
  it.each([
    { name: 'example' },
    { $schema: manifest.$schema },
    { ...manifest, $schema: 'other' },
    { ...manifest, $schema: 1 },
    null,
    [],
  ])('rejects invalid required fields: %j', (value) => {
    expect(openPluginsManifestSchema.safeParse(value).success).toBe(false);
  });
  it('validates metadata by JSON type only and permits an empty author', () => {
    // spec 1.0.0 §5.4: semver, URL, email and SPDX syntax are recommendations.
    expect(
      openPluginsManifestSchema.safeParse({
        ...manifest,
        version: 'nightly',
        description: '',
        author: { email: 'local', url: 'local' },
        homepage: 'local',
        repository: 'local',
        license: 'custom',
        keywords: ['tools'],
      }).success,
    ).toBe(true);
    expect(openPluginsManifestSchema.safeParse({ ...manifest, author: {} }).success).toBe(true);
  });
  // spec 1.0.0 §5.4: author is closed; permitted metadata fields retain their JSON types.
  it.each([
    { author: 'person' },
    { author: { extra: true } },
    { author: { name: 2 } },
    { version: 1 },
    { description: false },
    { keywords: [1] },
  ])('rejects invalid metadata: %j', (fields) => {
    expect(openPluginsManifestSchema.safeParse({ ...manifest, ...fields }).success).toBe(false);
  });
  // spec 1.0.0 §5.2 / §6.1: removed fields have no semantics, irrespective of value or path safety.
  it.each([
    'commands',
    'agents',
    'skills',
    'rules',
    'hooks',
    'mcpServers',
    'lspServers',
    'outputStyles',
    'schemaVersion',
    'logo',
    'displayName',
    'bogus',
  ])('ignores unknown field %s', (field) => {
    expect(
      openPluginsManifestSchema.parse({
        ...manifest,
        [field]: { paths: ['../missing'], bogus: true },
      }),
    ).toEqual(manifest);
  });
  it('retains client extension data without interpreting unknown namespaces', () => {
    // spec 1.0.0 §8.1: unimplemented namespace values are ignored without validation.
    const extensions = { 'com.example.client': { setting: true }, 'org.unknown.client': 1 };
    expect(openPluginsManifestSchema.parse({ ...manifest, extensions }).extensions).toEqual(
      extensions,
    );
  });
  // spec 1.0.0 §8.1: non-object extensions are ignored, not fatal.
  it.each([null, [], 'invalid', 1])('ignores non-object extensions %j', (extensions) => {
    expect(openPluginsManifestSchema.parse({ ...manifest, extensions }).extensions).toBeUndefined();
  });
});

describe('Agent Plugins MCP schema', () => {
  /** spec 1.0.0 §7.2.1: required canonical MCP schema identifier. */
  const $schema = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';
  // spec 1.0.0 §7.2.1: empty servers and all three closed transports are valid.
  it.each([
    {},
    {
      local: {
        type: 'stdio',
        command: 'node',
        args: ['../opaque'],
        env: { VALUE: 'text' },
        cwd: './data',
      },
    },
    {
      remote: {
        type: 'streamable-http',
        url: 'https://example.com/mcp',
        headers: { 'X-Tenant': 'public' },
      },
      legacy: { type: 'sse', url: 'http://localhost/mcp' },
    },
  ])('accepts servers %j', (mcpServers) => {
    expect(openPluginsMcpSchema.safeParse({ $schema, mcpServers }).success).toBe(true);
  });
  // spec 1.0.0 §7.2.1 / official mcp.schema.json: required envelope, types, closed variants.
  it.each([
    {},
    { mcpServers: {} },
    { $schema, mcpServers: [] },
    { $schema: 'other', mcpServers: {} },
    { $schema, mcpServers: {}, extra: true },
    ...[
      {},
      { type: 'unknown' },
      { type: 'stdio', command: '' },
      { type: 'stdio', command: 'node', url: 'https://example.com' },
      { type: 'stdio', command: 'node', args: [1] },
      { type: 'stdio', command: 'node', env: { PLUGIN_ROOT: 'override' } },
      { type: 'stdio', command: 'node', env: { PLUGIN_DATA: 'override' } },
      { type: 'stdio', command: 'node', cwd: 'data' },
      { type: 'sse', url: '' },
      { type: 'streamable-http', url: 'https://example.com', headers: { X: 1 } },
      { type: 'sse', url: 'https://example.com', extensions: {} },
    ].map((server) => ({ $schema, mcpServers: { invalid: server } })),
  ])('rejects invalid MCP configuration %j', (value) => {
    expect(openPluginsMcpSchema.safeParse(value).success).toBe(false);
  });
});

// Legacy marketplace contract is outside Agent Plugins 1.0.0; preserved unchanged.
describe('openPluginsMarketplaceSchema', () => {
  const validEntry = { name: 'alpha', source: './plugins/alpha' };

  it('accepts a minimal marketplace with name + one plugin entry', () => {
    const result = openPluginsMarketplaceSchema.safeParse({
      name: 'my-market',
      plugins: [validEntry],
    });
    expect(result.success).toBe(true);
  });

  it('accepts optional owner and metadata.pluginRoot', () => {
    const result = openPluginsMarketplaceSchema.safeParse({
      name: 'my-market',
      owner: { name: 'Owner', email: 'o@example.com', url: 'https://example.com' },
      metadata: { pluginRoot: './plugins' },
      plugins: [validEntry],
    });
    expect(result.success).toBe(true);
  });

  it('accepts entry-level metadata overrides (description/version/author/license/keywords)', () => {
    const result = openPluginsMarketplaceSchema.safeParse({
      name: 'my-market',
      plugins: [
        {
          ...validEntry,
          description: 'A plugin',
          version: '1.0.0',
          author: { name: 'X' },
          license: 'MIT',
          keywords: ['k'],
        },
      ],
    });
    expect(result.success).toBe(true);
  });

  // Negative cases

  it('rejects an empty plugins array (spec requires >= 1 entry, §2.4)', () => {
    expect(openPluginsMarketplaceSchema.safeParse({ name: 'my-market', plugins: [] }).success).toBe(
      false,
    );
  });

  it('rejects a missing plugins field', () => {
    expect(openPluginsMarketplaceSchema.safeParse({ name: 'my-market' }).success).toBe(false);
  });

  it('rejects a missing name field', () => {
    expect(openPluginsMarketplaceSchema.safeParse({ plugins: [validEntry] }).success).toBe(false);
  });

  it('rejects an entry with a non-"./"-relative source', () => {
    expect(
      openPluginsMarketplaceSchema.safeParse({
        name: 'my-market',
        plugins: [{ name: 'alpha', source: 'plugins/alpha' }],
      }).success,
    ).toBe(false);
  });

  it('rejects an entry with a ".." source', () => {
    expect(
      openPluginsMarketplaceSchema.safeParse({
        name: 'my-market',
        plugins: [{ name: 'alpha', source: './../alpha' }],
      }).success,
    ).toBe(false);
  });

  it('rejects an unknown top-level field (confirms .strict())', () => {
    expect(
      openPluginsMarketplaceSchema.safeParse({
        name: 'my-market',
        plugins: [validEntry],
        bogus: true,
      }).success,
    ).toBe(false);
  });
});

describe('MCP record preservation', () => {
  it('retains every legal JSON server, environment and header key', () => {
    // spec 1.0.0 §7.2.1: these maps have string member names; __proto__ is not reserved.
    const config = {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        ['__proto__']: { type: 'stdio', command: 'node', env: { ['__proto__']: 'literal' } },
        remote: {
          type: 'sse',
          url: 'https://example.com/mcp',
          headers: { ['__proto__']: 'literal' },
        },
      },
    };
    expect(openPluginsMcpSchema.parse(config)).toEqual(config);
  });
  it('rejects an invalid transport even for a __proto__ server', () => {
    // spec 1.0.0 §7.2.1: member names never exempt entries from closed transport validation.
    expect(
      openPluginsMcpSchema.safeParse({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
        mcpServers: { ['__proto__']: { type: 'unknown' } },
      }).success,
    ).toBe(false);
  });
});
