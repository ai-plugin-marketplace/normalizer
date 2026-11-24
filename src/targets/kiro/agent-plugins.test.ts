/** Normalizer format policy, based on Kiro's documented metadata preference.
 * Extending that preference to loader behavior is an inference, not an observed host result.
 * @see https://kiro.dev/docs/powers/create/
 * @see https://kiro.dev/docs/powers/installation/
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bundleKiroPlugin } from './bundle.js';
import { scaffoldKiroFiles } from './scaffold.js';
import { validateKiroPlugin } from './validate.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-formats-'));
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Kiro power formats', () => {
  it('scaffolds the documented Agent Plugins manifest', () => {
    const [file] = scaffoldKiroFiles('sample', { description: 'A sample' });
    expect(file?.path).toBe('plugin.json');
    expect(JSON.parse(file?.content ?? '')).toMatchObject({
      name: 'sample',
      description: 'A sample',
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    });
  });

  it('applies the normalizer policy to select plugin.json when both manifests exist and validates the Agent Plugins MCP shape', () => {
    const source = path.join(root, 'sample');
    const output = path.join(root, 'output');
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(
      path.join(source, 'plugin.json'),
      scaffoldKiroFiles('sample')[0]?.content ?? '',
    );
    fs.writeFileSync(path.join(source, 'POWER.md'), 'invalid legacy content');
    fs.writeFileSync(
      path.join(source, 'mcp.json'),
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
        mcpServers: {
          local: { type: 'stdio', command: 'node' },
          remote: { type: 'streamable-http', url: 'https://example.com/mcp' },
          events: { type: 'sse', url: 'https://example.com/events' },
        },
      }),
    );
    expect(validateKiroPlugin(source)).toEqual([]);
    bundleKiroPlugin(source, output);
    expect(fs.existsSync(path.join(output, 'plugin.json'))).toBe(true);
    expect(fs.existsSync(path.join(output, 'POWER.md'))).toBe(false);
    expect(fs.readFileSync(path.join(output, 'mcp.json'), 'utf8')).toBe(
      fs.readFileSync(path.join(source, 'mcp.json'), 'utf8'),
    );
  });

  it('warns for legacy input while retaining its documented MCP options and output', () => {
    const source = path.join(root, 'sample');
    const output = path.join(root, 'output');
    fs.mkdirSync(source, { recursive: true });
    const power = '---\nname: sample\ndescription: Sample\nversion: 1.0.0\n---\nBody\n';
    const mcp = JSON.stringify({
      mcpServers: { remote: { url: 'https://example.com', oauth: { clientId: 'client' } } },
    });
    fs.writeFileSync(path.join(source, 'POWER.md'), power);
    fs.writeFileSync(path.join(source, 'mcp.json'), mcp);
    const findings = validateKiroPlugin(source);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe('soft');
    expect(findings[0]?.message).toContain('plugin.json');
    bundleKiroPlugin(source, output);
    expect(fs.readFileSync(path.join(output, 'POWER.md'), 'utf8')).toBe(power);
    expect(fs.readFileSync(path.join(output, 'mcp.json'), 'utf8')).toBe(mcp);
  });

  it('does not fall back from an invalid selected manifest even when legacy input exists', () => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'plugin.json'), '{}');
    fs.writeFileSync(
      path.join(root, 'POWER.md'),
      `---\nname: ${path.basename(root)}\ndescription: Sample\nversion: 1.0.0\n---\n`,
    );
    const findings = validateKiroPlugin(root);
    expect(
      findings.some(
        (finding) => finding.severity === 'hard' && finding.message.includes('plugin.json'),
      ),
    ).toBe(true);
    expect(findings.some((finding) => finding.message.includes('legacy'))).toBe(false);
  });

  it('rejects legacy MCP syntax when plugin.json is present', () => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(
      path.join(root, 'plugin.json'),
      scaffoldKiroFiles(path.basename(root))[0]?.content ?? '',
    );
    fs.writeFileSync(
      path.join(root, 'mcp.json'),
      JSON.stringify({ mcpServers: { local: { command: 'node' } } }),
    );
    expect(
      validateKiroPlugin(root).some(
        (finding) => finding.severity === 'hard' && finding.message.includes('mcp.json'),
      ),
    ).toBe(true);
  });
  // Kiro requires these fields even though Agent Plugins permits them to be omitted.
  it.each(['version', 'description', 'author', 'keywords'] as const)(
    'rejects a manifest missing %s without tightening Open Plugins',
    (field) => {
      fs.mkdirSync(root, { recursive: true });
      const original = JSON.parse(scaffoldKiroFiles('sample')[0]?.content ?? '') as Record<
        string,
        unknown
      >;
      const manifest = Object.fromEntries(
        Object.entries(original).filter(([key]) => key !== field),
      );
      fs.writeFileSync(path.join(root, 'plugin.json'), JSON.stringify(manifest));
      expect(
        validateKiroPlugin(root).some(
          (finding) =>
            finding.severity === 'hard' &&
            finding.code === 'schema-invalid' &&
            finding.message.includes(field),
        ),
      ).toBe(true);
    },
  );

  it('requires the author name', () => {
    fs.mkdirSync(root, { recursive: true });
    const manifest = JSON.parse(scaffoldKiroFiles('sample')[0]?.content ?? '') as Record<
      string,
      unknown
    >;
    manifest['author'] = {};
    fs.writeFileSync(path.join(root, 'plugin.json'), JSON.stringify(manifest));
    expect(
      validateKiroPlugin(root).some(
        (finding) =>
          finding.severity === 'hard' &&
          finding.code === 'schema-invalid' &&
          finding.message.includes('author'),
      ),
    ).toBe(true);
  });

  it('accepts the documented power-supabase directory with manifest name supabase', () => {
    const source = path.join(root, 'power-supabase');
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(
      path.join(source, 'plugin.json'),
      scaffoldKiroFiles('supabase')[0]?.content ?? '',
    );
    expect(validateKiroPlugin(source)).toEqual([]);
  });

  it.each([
    ['command', { type: 'stdio', command: 'node server.js' }],
    ['cwd', { type: 'stdio', command: 'node', cwd: './../outside' }],
    ['url', { type: 'streamable-http', url: 'not-a-url' }],
    ['headers', { type: 'sse', url: 'https://example.com', headers: { 'bad header': 'value' } }],
  ])('reports an invalid %s with the same soft severity as Open Plugins', (field, server) => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'plugin.json'), scaffoldKiroFiles('sample')[0]?.content ?? '');
    fs.writeFileSync(
      path.join(root, 'mcp.json'),
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
        mcpServers: { sample: server },
      }),
    );
    {
      const findings = validateKiroPlugin(root);
      expect(findings).toHaveLength(1);
      expect(findings[0]?.severity).toBe('soft');
      expect(findings[0]?.code).toBe('schema-invalid');
      expect(findings[0]?.message).toContain(field);
    }
  });
});
