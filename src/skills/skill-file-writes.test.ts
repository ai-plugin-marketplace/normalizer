/**
 * Tests how often a skill's frontmatter is written as YAML while a plugin is read and projected.
 *
 * Two writes are intended. The reader writes each skill's frontmatter once, without the source keys,
 * to check that it can be written at all: only the YAML writer itself tells exactly what it can
 * write, and a skill it cannot write is reported once, at read time. The frontmatter transform
 * writes a skill's frontmatter once per host where it edits it, to check the same after its edits,
 * unless the host leaves the skill out because of its audience and does not check the skill's
 * hand-written invocation keys there. Rendering then writes a host's
 * `SKILL.md` only when the audience transform changed the frontmatter after that (the prefixed name,
 * or a native control not already stated with its value); otherwise it reuses the text already
 * written.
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
import { openPlugin } from '../plugin-source.js';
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

/** One skill per way its frontmatter can be read, edited and written. */
function writeFixture(): void {
  write('skills/plain/SKILL.md', skillMd('plain'));
  write('skills/both/SKILL.md', skillMd('both', 'audience: both\n'));
  write('skills/model/SKILL.md', skillMd('model', 'model: inherit\nx-override: on\n'));
  write('skills/manual/SKILL.md', skillMd('manual', 'disable-model-invocation: true\n'));
  write('skills/user/SKILL.md', skillMd('user', 'audience: user\n'));
  write('skills/helper/SKILL.md', skillMd('helper', 'audience: agent\naudience-fallback: widen\n'));
  write('skills/hidden/SKILL.md', skillMd('hidden', 'audience: agent\n'));
}

/** Every skill of the fixture has frontmatter, so the reader writes each one once. */
const READ_WRITES = 7;

describe('how often frontmatter is written', () => {
  // Per host: the frontmatter transform's writes, rendering's writes, and the SKILL.md changes.
  it.each<[string, HostId | AudienceHost, number, number, readonly string[]]>([
    // `model` loses x-override (1). `user`, `helper` and `hidden` get a native control (3);
    // `both` and `model` reuse the text already written.
    ['Claude Code', 'claude-code', 1, 3, ['both', 'model', 'user', 'helper', 'hidden']],
    // `manual` relocates its key (1). `helper` is renamed under the prefix (1); `both`, `manual`
    // and `user` (whose control is a policy file) reuse the text already written.
    ['Codex', 'codex', 1, 1, ['both', 'manual', 'user', 'helper']],
    // `model` loses both keys (1); `manual` is left out before its file is written. `helper` is
    // renamed under the prefix (1).
    ['Claude.ai Chat', 'claude-ai-chat', 1, 1, ['both', 'model', 'helper']],
    // Only the source keys are removed: the reader's text is reused.
    ['a host the model does not cover yet', { kind: 'uncovered', label: 'Cursor' }, 0, 0, ['both']],
    [
      'a host that installs from the source',
      { kind: 'source-installed', label: 'Vercel Skills', gap: 'It reads the source.' },
      0,
      0,
      ['both', 'user', 'helper', 'hidden'],
    ],
  ])('on %s', (_label, host, transformWrites, renderWrites, written) => {
    writeFixture();
    const source = readSourceSkills(openPlugin(pluginDir, PLUGIN));
    expect(source.findings).toEqual([]);
    expect(vi.mocked(writeFrontmatterYaml)).toHaveBeenCalledTimes(READ_WRITES);

    const result = projectSkillsForHost(source.skills, {
      grid: gridRemovingOverride(),
      host: typeof host === 'string' ? { kind: 'grid', id: host } : host,
      plugin: PLUGIN,
      skillsEntries: source.entries,
      restrictingHostTargeted: true,
    });
    const skillFileWrites = result.changes.flatMap((change) =>
      change.kind === 'write' && change.path.endsWith('/SKILL.md')
        ? [change.path.split('/')[1]?.replace(/^agent-only-/, '')]
        : [],
    );
    expect(skillFileWrites.sort()).toEqual([...written].sort());
    expect(vi.mocked(writeFrontmatterYaml)).toHaveBeenCalledTimes(
      READ_WRITES + transformWrites + renderWrites,
    );
  });

  /** Reads the plugin and projects its skills onto one grid host. */
  function projectOnto(host: HostId) {
    const source = readSourceSkills(openPlugin(pluginDir, PLUGIN));
    expect(source.findings).toEqual([]);
    return projectSkillsForHost(source.skills, {
      grid: GRID,
      host: { kind: 'grid', id: host },
      plugin: PLUGIN,
      skillsEntries: source.entries,
      restrictingHostTargeted: true,
    });
  }

  it('does not write the edited frontmatter of a skill the host leaves out for its audience', () => {
    // Codex relocates the key, but cannot hide an agent-only skill, which is left out without a
    // widening fallback: only the reader writes the frontmatter.
    write(
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: agent\ndisable-model-invocation: true\n'),
    );
    const result = projectOnto('codex');
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
    expect(result.findings.map((finding) => finding.code)).toEqual(['skill-audience-omitted']);
    expect(vi.mocked(writeFrontmatterYaml)).toHaveBeenCalledTimes(1);
  });

  describe('a skill Claude Code leaves out, whose hand-written invocation keys are checked', () => {
    /** A grid on which Claude Code cannot honour a user-only skill and does not take x-override. */
    function gridOmittingUserOnly(): Grid {
      const grid = gridRemovingOverride();
      const audience = grid.hosts['claude-code'].skills.audience;
      audience.userOnly = {
        ...audience.userOnly,
        implementation: 'unavailable',
        fidelity: ['omitted'],
      };
      return grid;
    }

    function projectOntoClaudeCode() {
      const source = readSourceSkills(openPlugin(pluginDir, PLUGIN));
      expect(source.findings).toEqual([]);
      return projectSkillsForHost(source.skills, {
        grid: gridOmittingUserOnly(),
        host: { kind: 'grid', id: 'claude-code' },
        plugin: PLUGIN,
        skillsEntries: source.entries,
        restrictingHostTargeted: true,
      });
    }

    it('checks the keys as written when removing x-override leaves them unwritable', () => {
      // Without x-override, *invoke has no anchor: the edit is abandoned, and user-invocable: false
      // as written keeps the user out, against the declared audience.
      write(
        'skills/deploy/SKILL.md',
        skillMd('deploy', 'audience: user\nx-override: &invoke false\nuser-invocable: *invoke\n'),
      );
      const result = projectOntoClaudeCode();
      expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
      expect(result.findings.map((finding) => [finding.severity, finding.code])).toEqual([
        ['soft', 'skill-audience-omitted'],
        ['soft', 'skill-audience-conflict'],
      ]);
      expect(result.findings[1]?.message).toContain('user-invocable: false');
      // The reader's check, then the frontmatter transform's, which decides the keys checked.
      expect(vi.mocked(writeFrontmatterYaml)).toHaveBeenCalledTimes(2);
    });

    it('checks the keys as edited when the edit can be written', () => {
      // Without x-override, *invoke refers to x-fallback: user-invocable: true restricts nothing.
      write(
        'skills/deploy/SKILL.md',
        skillMd(
          'deploy',
          'audience: user\nx-fallback: &invoke true\nx-override: &invoke false\nuser-invocable: *invoke\n',
        ),
      );
      const result = projectOntoClaudeCode();
      expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
      expect(result.findings.map((finding) => [finding.severity, finding.code])).toEqual([
        ['soft', 'skill-audience-omitted'],
      ]);
      expect(vi.mocked(writeFrontmatterYaml)).toHaveBeenCalledTimes(2);
    });
  });

  it('reuses the text when the native control is already stated with its value', () => {
    // Claude Code's user-only control is disable-model-invocation: true, which the skill states.
    write(
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: user\ndisable-model-invocation: true\n'),
    );
    const result = projectOnto('claude-code');
    expect(result.changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content:
          '---\nname: deploy\ndescription: Does deploy.\ndisable-model-invocation: true\n---\n# deploy\n',
      },
    ]);
    expect(vi.mocked(writeFrontmatterYaml)).toHaveBeenCalledTimes(1);
  });

  it('writes the file again when the control is stated in another spelling', () => {
    // `yes` is read as true by Claude Code, but the YAML value is the string "yes": setting the
    // control changes it to true.
    write(
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: user\ndisable-model-invocation: yes\n'),
    );
    const result = projectOnto('claude-code');
    expect(result.changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content:
          '---\nname: deploy\ndescription: Does deploy.\ndisable-model-invocation: true\n---\n# deploy\n',
      },
    ]);
    expect(vi.mocked(writeFrontmatterYaml)).toHaveBeenCalledTimes(2);
  });

  it('writes a skill the reader cannot write only to find that out', () => {
    write('skills/deploy/SKILL.md', skillMd('deploy', 'audience: &who user\nowner: *who\n'));
    const source = readSourceSkills(openPlugin(pluginDir, PLUGIN));
    expect(source.findings.map((finding) => finding.code)).toEqual(['source-unreadable']);
    expect(vi.mocked(writeFrontmatterYaml)).toHaveBeenCalledTimes(1);
  });
});
