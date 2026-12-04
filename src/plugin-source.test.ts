/**
 * Tests for the plugin read path and the path-containment predicates it owns.
 *
 * Every test builds a real plugin in a temporary directory and reads it through `openPlugin`; no
 * file-system call is intercepted.
 *
 * `hasTraversalSegment` regression (PR #30 review): the traversal guards used a substring
 * `includes('..')`, which falsely rejected filenames merely containing consecutive dots (e.g.
 * `./my..config.json`). Traversal is a whole `..` path SEGMENT — split on both `/` and `\` so a
 * Windows-style `..\` cannot slip through.
 *
 * @see https://agent-plugins.org/specification.md
 * @see https://github.com/agentplugins/agent-plugins-spec/blob/v1.0.0/spec/1.0.0.md#41-general-requirements
 * @see https://nodejs.org/api/fs.html#file-open-constants (O_NOFOLLOW)
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  hasTraversalSegment,
  isContainedPackagePath,
  isSameOrWithin,
  openPlugin,
  parseFrontmatterFile,
  parseJsonFile,
} from './plugin-source.js';
import type { PluginFile, PluginSource } from './plugin-source.js';

let workDir: string;
let pluginDir: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-source-'));
  pluginDir = path.join(workDir, 'ops');
  fs.mkdirSync(pluginDir);
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const abs = path.join(pluginDir, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function link(target: string, relPath: string): void {
  const abs = path.join(pluginDir, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.symlinkSync(target, abs);
}

/** Reads `relPath` and returns the file, failing the test when it is not one. */
function fileAt(source: PluginSource, relPath: string): PluginFile {
  const result = source.read(relPath);
  if (result.kind !== 'file') throw new Error(`expected a file at ${relPath}, got ${result.kind}`);
  return result.file;
}

describe('openPlugin', () => {
  it('names the plugin after its directory unless a name is given', () => {
    expect(openPlugin(pluginDir).name).toBe('ops');
    expect(openPlugin(pluginDir, 'renamed').name).toBe('renamed');
  });

  it('throws when the directory does not exist', () => {
    expect(() => openPlugin(path.join(workDir, 'missing'))).toThrow(
      /does not exist or is not a directory/,
    );
  });

  it('throws when the path is a file', () => {
    fs.writeFileSync(path.join(workDir, 'file'), '');
    expect(() => openPlugin(path.join(workDir, 'file'))).toThrow(
      /does not exist or is not a directory/,
    );
  });
});

describe('PluginSource.read', () => {
  it('reads a regular file, keeping the path it was asked for', () => {
    write('.codex-plugin/plugin.json', '{"name":"ops"}\n');
    const file = fileAt(openPlugin(pluginDir), '.codex-plugin/plugin.json');
    expect(file.path).toBe('.codex-plugin/plugin.json');
    expect(file.text).toBe('{"name":"ops"}\n');
  });

  it('reports a path with nothing at it as absent', () => {
    expect(openPlugin(pluginDir).read('agents/x.md')).toEqual({ kind: 'absent' });
  });

  it('reports a path under a file as absent', () => {
    write('agents', '');
    expect(openPlugin(pluginDir).read('agents/x.md')).toEqual({ kind: 'absent' });
  });

  it('refuses a directory', () => {
    fs.mkdirSync(path.join(pluginDir, 'agents'));
    expect(openPlugin(pluginDir).read('agents')).toMatchObject({
      kind: 'unusable',
      reason: 'not-a-file',
      problem: 'is not a regular file',
    });
  });

  it('follows a link to a file inside the plugin', () => {
    write('shared/x.md', 'shared\n');
    link('../shared/x.md', 'agents/x.md');
    expect(fileAt(openPlugin(pluginDir), 'agents/x.md').text).toBe('shared\n');
  });

  it('refuses a link to a file outside the plugin, without reading it', () => {
    fs.writeFileSync(path.join(workDir, 'secret.md'), 'secret\n');
    link(path.join(workDir, 'secret.md'), 'agents/x.md');
    expect(openPlugin(pluginDir).read('agents/x.md')).toEqual({
      kind: 'unusable',
      reason: 'outside',
      problem: 'does not resolve within the plugin',
    });
  });

  it('refuses a file reached through a linked directory outside the plugin', () => {
    fs.mkdirSync(path.join(workDir, 'elsewhere'));
    fs.writeFileSync(path.join(workDir, 'elsewhere', 'plugin.json'), '{}');
    link(path.join(workDir, 'elsewhere'), '.codex-plugin');
    expect(openPlugin(pluginDir).read('.codex-plugin/plugin.json')).toMatchObject({
      reason: 'outside',
    });
  });

  it('refuses a dangling link, whose containment cannot be established', () => {
    link('../nowhere.md', 'agents/x.md');
    expect(openPlugin(pluginDir).read('agents/x.md')).toMatchObject({ reason: 'outside' });
  });

  it.each(['../ops-sibling/x.md', 'agents/../../x.md', '/etc/hosts', 'a\0b'])(
    'refuses %s, which is not a path inside the plugin',
    (relPath) => {
      expect(openPlugin(pluginDir).read(relPath)).toMatchObject({ reason: 'outside' });
    },
  );

  it.skipIf(process.getuid?.() === 0)('reports a file it has no permission to read', () => {
    write('agents/x.md', 'x\n');
    const file = path.join(pluginDir, 'agents', 'x.md');
    fs.chmodSync(file, 0o000);
    try {
      const result = openPlugin(pluginDir).read('agents/x.md');
      expect(result).toMatchObject({ kind: 'unusable', reason: 'unreadable' });
      expect(result.kind === 'unusable' && result.problem).toMatch(/^could not be read \(EACCES/);
    } finally {
      fs.chmodSync(file, 0o644);
    }
  });
});

describe('PluginSource.list', () => {
  it('lists entries in name order, classifying each link', () => {
    write('skills/b/SKILL.md', '');
    write('skills/a.txt', '');
    write('shared/c/SKILL.md', '');
    link('../shared/c', 'skills/c');
    fs.mkdirSync(path.join(workDir, 'outside'));
    link(path.join(workDir, 'outside'), 'skills/d');
    link('../nowhere', 'skills/e');
    expect(openPlugin(pluginDir).list('skills')).toEqual({
      kind: 'directory',
      entries: [
        { name: 'a.txt', kind: 'file', via: 'direct' },
        { name: 'b', kind: 'directory', via: 'direct' },
        { name: 'c', kind: 'directory', via: 'link-within' },
        { name: 'd', kind: 'directory', via: 'link-outside' },
        { name: 'e', kind: 'missing', via: 'link-outside' },
      ],
    });
  });

  it('lists the plugin root as the empty path', () => {
    write('README.md', '');
    expect(openPlugin(pluginDir).list('')).toEqual({
      kind: 'directory',
      entries: [{ name: 'README.md', kind: 'file', via: 'direct' }],
    });
  });

  it('reports a missing directory as absent, and a file as not a directory', () => {
    write('skills', '');
    const source = openPlugin(pluginDir);
    expect(source.list('agents')).toEqual({ kind: 'absent' });
    expect(source.list('skills')).toMatchObject({ kind: 'unusable', reason: 'not-a-directory' });
  });

  it('refuses a directory that is a link out of the plugin, or a dangling one', () => {
    fs.mkdirSync(path.join(workDir, 'outside'));
    link(path.join(workDir, 'outside'), 'skills');
    link('../nowhere', 'agents');
    const source = openPlugin(pluginDir);
    expect(source.list('skills')).toMatchObject({ reason: 'outside' });
    expect(source.list('agents')).toMatchObject({ reason: 'outside' });
  });

  it('lists a directory that is a link inside the plugin', () => {
    write('shared/x.md', '');
    link('shared', 'skills');
    expect(openPlugin(pluginDir).list('skills')).toEqual({
      kind: 'directory',
      entries: [{ name: 'x.md', kind: 'file', via: 'direct' }],
    });
  });
});

describe('PluginSource.resolve', () => {
  it('gives where a path resolves, relative to the root', () => {
    write('shared/c/SKILL.md', '');
    link('../shared/c', 'skills/c');
    const source = openPlugin(pluginDir);
    expect(source.resolve('')).toBe('');
    expect(source.resolve('skills/c')).toBe('shared/c');
    expect(source.resolve('skills/c/SKILL.md')).toBe('shared/c/SKILL.md');
  });

  it('gives nothing for a missing path, or one that resolves outside the plugin', () => {
    fs.mkdirSync(path.join(workDir, 'outside'));
    link(path.join(workDir, 'outside'), 'skills/d');
    const source = openPlugin(pluginDir);
    expect(source.resolve('skills/missing')).toBeUndefined();
    expect(source.resolve('skills/d')).toBeUndefined();
    expect(source.resolve('../ops')).toBeUndefined();
  });
});

describe('parseJsonFile', () => {
  const schema = z.object({ name: z.string() });

  it('returns the value a file holds when it matches the schema', () => {
    write('plugin.json', '{"name":"ops"}');
    expect(parseJsonFile(fileAt(openPlugin(pluginDir), 'plugin.json'), schema)).toEqual({
      ok: true,
      value: { name: 'ops' },
    });
  });

  it('reports text that is not JSON', () => {
    write('plugin.json', '{"name":');
    const result = parseJsonFile(fileAt(openPlugin(pluginDir), 'plugin.json'), schema);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.problem).toMatch(/^is not valid JSON \(/);
  });

  it('reports JSON that does not match the schema, naming the field', () => {
    write('plugin.json', '{"name":3}');
    const result = parseJsonFile(fileAt(openPlugin(pluginDir), 'plugin.json'), schema);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.problem).toMatch(/^does not match its schema \(name: /);
  });
});

describe('parseFrontmatterFile', () => {
  it('splits a Markdown file into frontmatter and body', () => {
    write('agents/x.md', '---\nname: x\n---\nBody.\n');
    const result = parseFrontmatterFile(fileAt(openPlugin(pluginDir), 'agents/x.md'));
    expect(result.ok && result.file.frontmatter?.toJS()).toEqual({ name: 'x' });
    expect(result.ok && result.file.body).toBe('Body.\n');
  });

  it('reports frontmatter that is not well-formed YAML', () => {
    write('agents/x.md', '---\nname: [unclosed\n---\nBody.\n');
    expect(parseFrontmatterFile(fileAt(openPlugin(pluginDir), 'agents/x.md')).ok).toBe(false);
  });
});

describe('isSameOrWithin', () => {
  it('holds for the path itself, a path below it, and anything below the root', () => {
    expect(isSameOrWithin('skills/a', 'skills/a')).toBe(true);
    expect(isSameOrWithin('skills/a/sub', 'skills/a')).toBe(true);
    expect(isSameOrWithin('skills/a', '')).toBe(true);
  });

  it('does not hold for a sibling that shares a prefix, or a parent', () => {
    expect(isSameOrWithin('skills/ab', 'skills/a')).toBe(false);
    expect(isSameOrWithin('skills', 'skills/a')).toBe(false);
  });
});

describe('isContainedPackagePath', () => {
  it('holds for a missing path inside the plugin', () => {
    expect(isContainedPackagePath(pluginDir, 'bin/server')).toBe(true);
  });

  it('does not hold for a missing path below a link out of the plugin', () => {
    fs.mkdirSync(path.join(workDir, 'outside'));
    link(path.join(workDir, 'outside'), 'bin');
    expect(isContainedPackagePath(pluginDir, 'bin/server')).toBe(false);
  });

  it('does not hold for a traversal out of the plugin', () => {
    expect(isContainedPackagePath(pluginDir, '../elsewhere')).toBe(false);
  });
});

describe('hasTraversalSegment', () => {
  it('detects a POSIX ".." segment: "./a/../b"', () => {
    expect(hasTraversalSegment('./a/../b')).toBe(true);
  });

  it('detects a leading ".." segment: "../x"', () => {
    expect(hasTraversalSegment('../x')).toBe(true);
  });

  it('detects a bare ".."', () => {
    expect(hasTraversalSegment('..')).toBe(true);
  });

  it('detects a backslash-separated ".." segment: "./a\\..\\b"', () => {
    expect(hasTraversalSegment('./a\\..\\b')).toBe(true);
  });

  it('detects a mixed-separator ".." segment: "./a/..\\b"', () => {
    expect(hasTraversalSegment('./a/..\\b')).toBe(true);
  });

  it('does NOT flag a filename containing consecutive dots: "./my..config.json"', () => {
    expect(hasTraversalSegment('./my..config.json')).toBe(false);
  });

  it('does NOT flag a directory name containing consecutive dots: "./a..b/c.json"', () => {
    expect(hasTraversalSegment('./a..b/c.json')).toBe(false);
  });

  it('does NOT flag a traversal-free path: "./a/b.json"', () => {
    expect(hasTraversalSegment('./a/b.json')).toBe(false);
  });

  it('does NOT flag a single-dot segment: "./a/./b"', () => {
    expect(hasTraversalSegment('./a/./b')).toBe(false);
  });
});
