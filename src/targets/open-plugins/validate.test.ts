/**
 * Filesystem validation and failure boundaries from Agent Plugins 1.0.0.
 * @see https://agent-plugins.org/specification.md
 * @see https://github.com/agentplugins/agent-plugins-spec/blob/v1.0.0/spec/1.0.0.md
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { validateOpenPluginsPlugin } from './validate.js';

let tmpDir: string;
let outsideDir: string;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-plugins-'));
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-plugin-'));
});
afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.rmSync(outsideDir, { recursive: true, force: true });
});

/** Write package data without relying on scaffold output. */
function writeFile(rel: string, content: string): void {
  const full = path.join(tmpDir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

/** spec 1.0.0 §5.2: manually authored minimal manifest and optional test data. */
function writeManifest(fields: Record<string, unknown> = {}): void {
  writeFile(
    'plugin.json',
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'example',
      ...fields,
    }),
  );
}

/** spec 1.0.0 §7.2.1: manually authored MCP envelope. */
function writeMcp(mcpServers: Record<string, unknown>): void {
  writeFile(
    'mcp.json',
    JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers,
    }),
  );
}

/** Keep asymmetric matcher values opaque to typed fixture construction. */
function containing(value: Record<string, unknown>): unknown {
  return expect.objectContaining(value);
}

/** Match a diagnostic's relevant subject without coupling tests to presentation. */
function containingText(value: string): unknown {
  return expect.stringContaining(value);
}

describe('manifest loading', () => {
  it('accepts absent optional metadata and an author without a name', () => {
    writeManifest();
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([]);
    writeManifest({ author: {} });
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([]);
  });
  it('requires a root manifest, including when only the former path exists', () => {
    writeFile('.plugin/plugin.json', '{"name":"example"}');
    // spec 1.0.0 §4.1(2), §5.1: only root plugin.json can be the manifest.
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
      containing({
        severity: 'hard',
        code: 'schema-invalid',
        message: containingText('plugin.json'),
      }),
    ]);
  });
  it('accepts a root manifest and absent optional component locations', () => {
    writeManifest();
    // spec 1.0.0 §6.2: missing skills/ and mcp.json are not errors.
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([]);
  });
  // spec 1.0.0 §5.2–§5.5: invalid manifest prevents discovery of components.
  it.each([
    '{bad json',
    '{}',
    '{"name":"example"}',
    '{"$schema":"wrong","name":"example"}',
    '{"$schema":"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json","name":"Bad Name"}',
  ])('rejects manifest before component discovery: %s', (content) => {
    writeFile('plugin.json', content);
    writeFile('skills', 'wrong kind');
    writeFile('mcp.json', '{bad');
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
      containing({
        severity: 'hard',
        code: 'schema-invalid',
        message: containingText('plugin.json'),
      }),
    ]);
  });
  it('reports each unknown field and ignores unsafe or missing declared paths', () => {
    writeManifest({
      commands: '../missing',
      skills: ['./missing'],
      schemaVersion: 'old',
      logo: './logo.png',
    });
    // spec 1.0.0 §5.2 / §6.1: unknown fields warn individually and cannot override discovery.
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual(
      ['commands', 'skills', 'schemaVersion', 'logo'].map((field) =>
        containing({
          severity: 'soft',
          code: 'schema-invalid',
          message: containingText(field),
        }),
      ),
    );
  });
  it('continues to discover components after unknown-field warnings', () => {
    writeManifest({ bogus: true });
    writeFile('mcp.json', '{bad');
    // spec 1.0.0 §5.2 / §7.2.2: unknown metadata does not prevent MCP diagnostics.
    expect(validateOpenPluginsPlugin(tmpDir).map((f) => f.severity)).toEqual(['soft', 'soft']);
  });
  // spec 1.0.0 §8.1: non-object extensions must be reported and ignored.
  it.each([null, [], 1, 'invalid'])('warns for invalid extensions %j', (extensions) => {
    writeManifest({ extensions });
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
      containing({ severity: 'soft', message: containingText('extensions') }),
    ]);
  });
  // spec 1.0.0 §4.2 / §8.2: there is no reserved .plugin metadata directory.
  it.each(['.plugin/extra.txt', '.plugin/nested/file', '.plugin'])(
    'ignores legacy metadata layout %s',
    (rel) => {
      writeManifest();
      writeFile(rel, 'unrelated');
      expect(validateOpenPluginsPlugin(tmpDir)).toEqual([]);
    },
  );
});

describe('fixed component locations', () => {
  // spec 1.0.0 §6.2: wrong-kind component locations invalidate that component type only.
  it.each(['skills', 'mcp.json'])(
    'reports wrong-kind %s and continues with other components',
    (location) => {
      writeManifest();
      if (location === 'skills') {
        writeFile('skills', 'not a directory');
        writeFile('mcp.json', '{bad');
      } else {
        fs.mkdirSync(path.join(tmpDir, 'mcp.json'));
        writeFile('skills', 'not a directory');
      }
      expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
        containing({ severity: 'soft', message: containingText('skills') }),
        containing({ severity: 'soft', message: containingText('mcp.json') }),
      ]);
    },
  );
  it('accepts an empty skills directory and empty MCP servers', () => {
    writeManifest();
    fs.mkdirSync(path.join(tmpDir, 'skills'));
    writeMcp({});
    // spec 1.0.0 §6.2 / §7.2.1: neither component type requires entries.
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([]);
  });
  // spec 1.0.0 §4.1: manifest escapes are fatal; fixed-location escapes affect that type only.
  it.each(['plugin.json', 'skills', 'mcp.json'])('rejects filesystem escape at %s', (location) => {
    writeManifest();
    const outside = path.join(outsideDir, location);
    if (location === 'skills') fs.mkdirSync(outside);
    else fs.writeFileSync(outside, '{}');
    if (location === 'plugin.json') fs.unlinkSync(path.join(tmpDir, location));
    fs.symlinkSync(outside, path.join(tmpDir, location));
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
      containing({
        severity: location === 'plugin.json' ? 'hard' : 'soft',
        message: containingText(location),
      }),
    ]);
  });
});

describe('filesystem-resolved containment', () => {
  it('accepts fixed locations symlinked within the package', () => {
    writeManifest();
    fs.mkdirSync(path.join(tmpDir, 'bundled-skills'));
    fs.symlinkSync(path.join(tmpDir, 'bundled-skills'), path.join(tmpDir, 'skills'));
    // spec 1.0.0 §4.1(3): in-root symlink targets are permitted.
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([]);
  });
  // spec 1.0.0 §4.1(3–4): filesystem resolution must precede the containment decision.
  it.each(['command', 'cwd'])(
    'rejects symlink traversal hidden by lexical normalization in %s',
    (field) => {
      writeManifest();
      fs.mkdirSync(path.join(outsideDir, 'child'));
      fs.writeFileSync(path.join(outsideDir, 'target'), 'outside');
      writeFile('target', 'inside');
      fs.symlinkSync(path.join(outsideDir, 'child'), path.join(tmpDir, 'escape'));
      writeMcp({ invalid: { type: 'stdio', command: 'node', [field]: './escape/../target' } });
      expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
        containing({ severity: 'soft', message: containingText('invalid') }),
      ]);
    },
  );
  it('rejects a missing executable beneath an external symlink', () => {
    writeManifest();
    fs.symlinkSync(outsideDir, path.join(tmpDir, 'escape'));
    writeMcp({ invalid: { type: 'stdio', command: './escape/not-installed' } });
    // spec 1.0.0 §4.1(4): missing leaves do not exempt existing ancestors from containment.
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
      containing({ severity: 'soft', message: containingText('invalid') }),
    ]);
  });
});

describe('MCP loading', () => {
  // spec 1.0.0 §7.2.1–§7.2.2: malformed envelopes disable MCP without rejecting the plugin.
  it.each([
    '{broken',
    '[]',
    '{}',
    '{"$schema":"wrong","mcpServers":{}}',
    '{"$schema":"https://agent-plugins.org/schemas/1.0.0/mcp.schema.json","mcpServers":{},"extra":true}',
  ])('reports malformed mcp.json %s', (content) => {
    writeManifest();
    writeFile('mcp.json', content);
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
      containing({
        severity: 'soft',
        code: 'schema-invalid',
        message: containingText('mcp.json'),
      }),
    ]);
  });
  it('reports invalid servers individually while retaining valid siblings', () => {
    writeManifest();
    writeMcp({
      good: { type: 'stdio', command: 'node' },
      bad: { type: 'stdio', command: '' },
      other: { type: 'unknown' },
    });
    // spec 1.0.0 §7.2.2(3): each invalid server has its own failure boundary.
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual(
      ['bad', 'other'].map((name) =>
        containing({ severity: 'soft', message: containingText(name) }),
      ),
    );
  });
  // spec 1.0.0 §7.2.1: executable token, contained cwd, safe HTTP endpoints and headers.
  it.each([
    { type: 'stdio', command: 'node --version' },
    { type: 'stdio', command: '/usr/bin/node' },
    { type: 'stdio', command: '../escape' },
    { type: 'stdio', command: '${PLUGIN_ROOT}/server' },
    { type: 'stdio', command: 'node', cwd: './..' },
    { type: 'stdio', command: 'node', cwd: '${PLUGIN_ROOT}/..' },
    { type: 'stdio', command: 'node', cwd: '${PLUGIN_DATA}/..' },
    { type: 'streamable-http', url: 'http://example.com/mcp' },
    { type: 'streamable-http', url: 'https://user:pass@example.com/mcp' },
    { type: 'sse', url: 'https://example.com/#fragment' },
    { type: 'sse', url: 'file:///tmp/server' },
    { type: 'sse', url: 'https://@example.com/mcp' },
    { type: 'sse', url: 'relative' },
    { type: 'sse', url: 'https://example.com', headers: { X: 'a', x: 'b' } },
    { type: 'sse', url: 'https://example.com', headers: { 'Bad Header': 'a' } },
    { type: 'sse', url: 'https://example.com', headers: { X: 'bad\r\nvalue' } },
  ])('rejects semantically invalid server %j', (server) => {
    writeManifest();
    writeMcp({ invalid: server });
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
      containing({ severity: 'soft', message: containingText('invalid') }),
    ]);
  });
  // spec 1.0.0 §7.2.1 / §4.1(5): opaque args/env; loopback HTTP; contained package paths.
  it.each([
    {
      type: 'stdio',
      command: 'node',
      args: ['../opaque', '${PLUGIN_DATA}/state'],
      env: { CONFIG: '/opaque' },
      cwd: '${PLUGIN_DATA}/cache',
    },
    { type: 'stdio', command: './bin/server', cwd: '${PLUGIN_ROOT}/data' },
    { type: 'streamable-http', url: 'http://127.0.0.2/mcp' },
    { type: 'sse', url: 'http://[::1]/mcp' },
    { type: 'sse', url: 'http://localhost/mcp' },
  ])('accepts portable server %j', (server) => {
    writeManifest();
    writeFile('bin/server', 'executable');
    fs.mkdirSync(path.join(tmpDir, 'data'));
    writeMcp({ portable: server });
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([]);
  });
  // spec 1.0.0 §4.1(4), §7.2.1: symlink escapes invalidate the server entry.
  it.each(['command', 'cwd'])('rejects a symlink escape in %s', (field) => {
    writeManifest();
    fs.symlinkSync(outsideDir, path.join(tmpDir, 'escape'));
    writeMcp({ invalid: { type: 'stdio', command: 'node', [field]: './escape' } });
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
      containing({ severity: 'soft', message: containingText('invalid') }),
    ]);
  });
});

describe('portable cwd roots and placeholder expansion', () => {
  // spec 1.0.0 §7.2.1 / §9.1: the data root's client-selected name cannot justify an escape.
  it.each(['${PLUGIN_DATA}/../plugin-data', '${PLUGIN_DATA}/cache/../../plugin-data'])(
    'rejects traversal above the opaque data boundary: %s',
    (cwd) => {
      writeManifest();
      writeMcp({ local: { type: 'stdio', command: 'node', cwd } });
      expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
        containing({ severity: 'soft', message: containingText('local') }),
      ]);
    },
  );
  // spec 1.0.0 §9.2: every original placeholder is expanded once; embedded absolute text is not a new path root.
  it.each([
    '${PLUGIN_DATA}/cache/${PLUGIN_DATA}',
    '${PLUGIN_DATA}/cache/${PLUGIN_ROOT}',
    '${PLUGIN_ROOT}/cache/${PLUGIN_DATA}',
    './cache/${PLUGIN_DATA}',
    '${PLUGIN_DATA}/cache/../state',
  ])('accepts contained cwd with repeated or mixed placeholders: %s', (cwd) => {
    writeManifest();
    writeMcp({ local: { type: 'stdio', command: 'node', cwd } });
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([]);
  });
  // spec 1.0.0 §9.2: placeholder-looking text introduced by expansion remains literal.
  it.each(['${PLUGIN_DATA}', '${PLUGIN_ROOT}', '${PLUGIN_DATA}suffix'])(
    'does not rescan installation path text: %s',
    (name) => {
      const plugin = path.join(tmpDir, name);
      fs.mkdirSync(plugin);
      fs.writeFileSync(
        path.join(plugin, 'plugin.json'),
        JSON.stringify({
          $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
          name: 'example',
        }),
      );
      fs.writeFileSync(
        path.join(plugin, 'mcp.json'),
        JSON.stringify({
          $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
          mcpServers: { local: { type: 'stdio', command: 'node', cwd: '${PLUGIN_ROOT}' } },
        }),
      );
      expect(validateOpenPluginsPlugin(plugin)).toEqual([]);
    },
  );
});

describe('skill entry containment', () => {
  // spec 1.0.0 §4.1 / §7.1: an external directory or SKILL.md invalidates that skill only.
  it.each(['directory', 'file'])('reports an escaping skill %s and continues with MCP', (kind) => {
    writeManifest();
    fs.writeFileSync(
      path.join(outsideDir, 'SKILL.md'),
      '---\nname: unsafe\ndescription: Example\n---\nExample',
    );
    writeFile('skills/safe/SKILL.md', '---\nname: safe\ndescription: Example\n---\nExample');
    if (kind === 'directory') {
      fs.symlinkSync(outsideDir, path.join(tmpDir, 'skills', 'unsafe'));
    } else {
      fs.mkdirSync(path.join(tmpDir, 'skills', 'unsafe'));
      fs.symlinkSync(
        path.join(outsideDir, 'SKILL.md'),
        path.join(tmpDir, 'skills', 'unsafe', 'SKILL.md'),
      );
    }
    writeMcp({ invalid: { type: 'unknown' } });
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
      containing({ severity: 'soft', message: containingText('unsafe') }),
      containing({ severity: 'soft', message: containingText('invalid') }),
    ]);
  });
  it('allows skill directory and SKILL.md symlinks that remain in the package', () => {
    writeManifest();
    writeFile('bundled/SKILL.md', '---\nname: example\ndescription: Example\n---\nExample');
    fs.mkdirSync(path.join(tmpDir, 'skills', 'file'), { recursive: true });
    fs.symlinkSync(path.join(tmpDir, 'bundled'), path.join(tmpDir, 'skills', 'directory'));
    fs.symlinkSync(
      path.join(tmpDir, 'bundled', 'SKILL.md'),
      path.join(tmpDir, 'skills', 'file', 'SKILL.md'),
    );
    // spec 1.0.0 §4.1(3): paths may resolve through symlinks to in-root targets.
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([]);
  });
  it('does not recursively discover deeper skills or differently named files', () => {
    writeManifest();
    writeFile('skills/group/skill.md', 'not a discovered skill');
    fs.mkdirSync(path.join(tmpDir, 'skills', 'group', 'nested'));
    fs.symlinkSync(outsideDir, path.join(tmpDir, 'skills', 'group', 'nested', 'SKILL.md'));
    // spec 1.0.0 §7.1: only exact SKILL.md paths in immediate skill directories are discovered.
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([]);
  });
});

describe('MCP JSON member names', () => {
  it('reports invalid servers whose JSON name is __proto__', () => {
    writeManifest();
    writeMcp({ ['__proto__']: { type: 'unknown' } });
    // spec 1.0.0 §7.2.2(3): every own server member has the same independent validation boundary.
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
      containing({ severity: 'soft', message: containingText('__proto__') }),
    ]);
  });
  // spec 1.0.0 §7.2.1: HTTP header names are case-insensitive, including legal __proto__ names.
  it.each(['sse', 'streamable-http'])('reports case-duplicate __proto__ headers for %s', (type) => {
    writeManifest();
    writeMcp({
      remote: {
        type,
        url: 'https://example.com/mcp',
        headers: { ['__proto__']: 'a', __PROTO__: 'b' },
      },
    });
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
      containing({ severity: 'soft', message: containingText('remote') }),
    ]);
  });
  it('validates the value of a __proto__ header', () => {
    writeManifest();
    writeMcp({
      remote: {
        type: 'sse',
        url: 'https://example.com/mcp',
        headers: { ['__proto__']: 'bad\r\nvalue' },
      },
    });
    // spec 1.0.0 §7.2.1: every configured header value must be a valid HTTP field value.
    expect(validateOpenPluginsPlugin(tmpDir)).toEqual([
      containing({ severity: 'soft', message: containingText('remote') }),
    ]);
  });
});
