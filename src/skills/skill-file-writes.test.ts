/**
 * Tests that a host's `SKILL.md` is written once per change: the reader and the transforms decide
 * whether a skill's frontmatter can be written without writing it, and rendering the drafts writes
 * each changed file once.
 *
 * `writeFrontmatterYaml` is the one place a skill's frontmatter is handed to the YAML writer, so it
 * is the seam counted here. It is wrapped, not replaced: every call still writes the YAML.
 *
 * @see ../../docs/specs/unified-model.md sections 5.1 and 5.3
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadCapabilityGrid } from '../capability-grid/lookup.js';
import type { Grid, HostId } from '../capability-grid/schema.js';
import type { AudienceHost } from './model.js';
import { writeFrontmatterYaml } from './frontmatter-yaml.js';
import { projectSkillsForHost } from './skill-projection.js';
import { readSourceSkills } from './source-skills.js';

vi.mock('./frontmatter-yaml.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./frontmatter-yaml.js')>();
  return { ...actual, writeFrontmatterYaml: vi.fn(actual.writeFrontmatterYaml) };
});

const GRID = loadCapabilityGrid();
const PLUGIN = 'ops';

let pluginDir: string;

beforeEach(() => {
  pluginDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-file-writes-'));
  vi.mocked(writeFrontmatterYaml).mockClear();
});

afterEach(() => {
  fs.rmSync(pluginDir, { recursive: true, force: true });
});

function write(relPath: string, content: string): void {
  const abs = path.join(pluginDir, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function skillMd(name: string, extra = ''): string {
  return `---\nname: ${name}\ndescription: Does ${name}.\n${extra}---\n# ${name}\n`;
}

/** A copy of the shipped grid on which Claude Code does not accept `x-override`. */
function gridRemovingOverride(): Grid {
  const grid = structuredClone(GRID);
  grid.hosts['claude-code'].skills.frontmatter.keys['x-override'] = {
    handling: 'remove',
    evidence: [{ kind: 'documentation', ref: 'https://example.com', date: '2026-01-15' }],
  };
  return grid;
}

describe('each SKILL.md change is written once', () => {
  it.each<[string, HostId | AudienceHost]>([
    ['Claude Code', 'claude-code'],
    ['Codex', 'codex'],
    ['Claude.ai Chat', 'claude-ai-chat'],
    ['a host the model does not cover yet', { kind: 'uncovered', label: 'Cursor' }],
    [
      'a host that installs from the source',
      { kind: 'source-installed', label: 'Vercel Skills', gap: 'It reads the source.' },
    ],
  ])('on %s, reading and projecting included', (_label, host) => {
    // Kept as written, source keys removed, a key removed or relocated, a native control written,
    // renamed under the prefix, and left out: every way a skill's file is or is not written.
    write('skills/plain/SKILL.md', skillMd('plain'));
    write('skills/both/SKILL.md', skillMd('both', 'audience: both\n'));
    write('skills/model/SKILL.md', skillMd('model', 'model: inherit\nx-override: on\n'));
    write('skills/manual/SKILL.md', skillMd('manual', 'disable-model-invocation: true\n'));
    write('skills/user/SKILL.md', skillMd('user', 'audience: user\n'));
    write(
      'skills/helper/SKILL.md',
      skillMd('helper', 'audience: agent\naudience-fallback: widen\n'),
    );
    write('skills/hidden/SKILL.md', skillMd('hidden', 'audience: agent\n'));

    const source = readSourceSkills(pluginDir, PLUGIN);
    expect(source.findings).toEqual([]);
    expect(vi.mocked(writeFrontmatterYaml)).not.toHaveBeenCalled();

    const result = projectSkillsForHost(source.skills, {
      grid: gridRemovingOverride(),
      host: typeof host === 'string' ? { kind: 'grid', id: host } : host,
      plugin: PLUGIN,
      skillsEntries: source.entries,
      restrictingHostTargeted: true,
    });
    const skillFileWrites = result.changes.filter(
      (change) => change.kind === 'write' && change.path.endsWith('/SKILL.md'),
    );
    expect(skillFileWrites.length).toBeGreaterThan(0);
    expect(vi.mocked(writeFrontmatterYaml)).toHaveBeenCalledTimes(skillFileWrites.length);
  });

  it('does not write a file that the reader leaves out because it cannot be written', () => {
    write('skills/deploy/SKILL.md', skillMd('deploy', 'audience: &who user\nowner: *who\n'));
    const source = readSourceSkills(pluginDir, PLUGIN);
    expect(source.findings.map((finding) => finding.code)).toEqual(['source-unreadable']);
    expect(vi.mocked(writeFrontmatterYaml)).not.toHaveBeenCalled();
  });
});
