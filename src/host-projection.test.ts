/**
 * Integration tests for host projection: a plugin tree on disk, projected through the public entry
 * point, with the returned changes applied to a copy as a build would apply them.
 *
 * Expected values are written from the unified model:
 *
 * - §4: one outcome per feature per targeted host; `unavailable` is reported with `[omitted]`.
 * - §4.1: reports are scoped to targeted hosts only.
 * - §4.2: Cursor, Gemini CLI and Kiro are re-expressed against the model later, so nothing is
 *   reported for them.
 * - §5.1: the audience table, the omission default with its warning, and the `agent-only-` prefix.
 * - §5.3: `audience` and `audience-fallback` exist only in the source.
 *
 * @see ../docs/specs/unified-model.md sections 4, 4.1, 4.2, 5.1 and 5.3
 * @see https://code.claude.com/docs/en/skills.md#control-who-invokes-a-skill
 * @see https://learn.chatgpt.com/docs/build-skills.md#optional-metadata
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { projectPluginForHosts } from './index.js';
import type { FeatureOutcome, HostFileChange, HostProjection, HostTarget } from './index.js';

let workDir: string;
let pluginDir: string;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-projection-'));
  pluginDir = path.join(workDir, 'ops');
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});

function write(dir: string, relPath: string, content: string): void {
  const abs = path.join(dir, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function skillMd(name: string, extra = ''): string {
  return `---\nname: ${name}\ndescription: Does ${name}.\n${extra}---\n# ${name}\n`;
}

/** Applies a host's changes, in order, to a fresh copy of the plugin, and returns the copy. */
function applyTo(host: HostProjection): string {
  const dest = path.join(workDir, `out-${host.target}`);
  fs.cpSync(pluginDir, dest, { recursive: true });
  const abs = (rel: string) => path.join(dest, ...rel.split('/'));
  for (const change of host.changes satisfies readonly HostFileChange[]) {
    if (change.kind === 'write') write(dest, change.path, change.content);
    else if (change.kind === 'remove') fs.rmSync(abs(change.path), { recursive: true });
    else fs.renameSync(abs(change.from), abs(change.to));
  }
  return dest;
}

/** Every file under `dir`, relative to it, sorted. */
function tree(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .map((rel) => rel.split(path.sep).join('/'))
    .sort();
}

function read(dir: string, relPath: string): string {
  return fs.readFileSync(path.join(dir, ...relPath.split('/')), 'utf-8');
}

function summary(outcomes: readonly FeatureOutcome[]) {
  return outcomes.map((o) => [o.subject, o.implementation, o.fidelity]);
}

function hostFor(hosts: readonly HostProjection[], target: HostTarget): HostProjection {
  const host = hosts.find((candidate) => candidate.target === target);
  if (host === undefined) throw new Error(`no projection for ${target}`);
  return host;
}

/** A plugin with one skill of each kind, plus a script that must travel with its skill. */
function writePlugin(): void {
  write(pluginDir, '.claude-plugin/plugin.json', '{"name":"ops"}\n');
  write(pluginDir, 'skills/plain/SKILL.md', skillMd('plain'));
  write(pluginDir, 'skills/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
  write(pluginDir, 'skills/triage/SKILL.md', skillMd('triage', 'audience: agent\n'));
  write(
    pluginDir,
    'skills/review/SKILL.md',
    skillMd('review', 'audience: agent\naudience-fallback: widen\n'),
  );
  write(pluginDir, 'skills/review/scripts/check.sh', '#!/bin/sh\nexit 0\n');
}

describe('projectPluginForHosts: one skill of each audience', () => {
  it('Claude Code: every audience is native, through frontmatter keys', () => {
    writePlugin();
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
    expect(findings).toEqual([]);
    const claude = hostFor(hosts, 'claude');
    expect(claude.findings).toEqual([]);
    expect(summary(claude.outcomes)).toEqual([
      ['deploy', 'native', []],
      ['plain', 'native', []],
      ['review', 'native', []],
      ['triage', 'native', []],
    ]);
    expect(claude.outcomes.every((o) => o.host === 'claude-code')).toBe(true);
    expect(claude.outcomes.every((o) => o.feature === 'skills.audience')).toBe(true);

    const out = applyTo(claude);
    expect(tree(out)).toEqual(tree(pluginDir));
    expect(read(out, 'skills/deploy/SKILL.md')).toBe(
      '---\nname: deploy\ndescription: Does deploy.\ndisable-model-invocation: true\n---\n# deploy\n',
    );
    expect(read(out, 'skills/triage/SKILL.md')).toBe(
      '---\nname: triage\ndescription: Does triage.\nuser-invocable: false\n---\n# triage\n',
    );
    expect(read(out, 'skills/review/SKILL.md')).toBe(
      '---\nname: review\ndescription: Does review.\nuser-invocable: false\n---\n# review\n',
    );
    expect(read(out, 'skills/plain/SKILL.md')).toBe(skillMd('plain'));
  });

  it('Codex: policy file for user only, omission and prefix for agent only', () => {
    writePlugin();
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(findings).toEqual([]);
    const codex = hostFor(hosts, 'codex');
    expect(summary(codex.outcomes)).toEqual([
      ['deploy', 'native', []],
      ['plain', 'native', []],
      ['review', 'projection', ['widened']],
      ['triage', 'unavailable', ['omitted']],
    ]);
    expect(codex.outcomes.every((o) => o.host === 'codex')).toBe(true);
    expect(codex.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-audience-widened'],
      ['soft', 'skill-audience-omitted'],
    ]);
    expect(codex.findings[1]?.message).toContain('"triage"');
    expect(codex.findings[1]?.message).toContain('Codex');
    expect(codex.findings.every((f) => f.plugin === 'ops')).toBe(true);

    const out = applyTo(codex);
    expect(tree(out)).toEqual([
      '.claude-plugin/plugin.json',
      'skills/agent-only-review/SKILL.md',
      'skills/agent-only-review/scripts/check.sh',
      'skills/deploy/SKILL.md',
      'skills/deploy/agents/openai.yaml',
      'skills/plain/SKILL.md',
    ]);
    expect(read(out, 'skills/deploy/SKILL.md')).toBe(
      '---\nname: deploy\ndescription: Does deploy.\n---\n# deploy\n',
    );
    expect(read(out, 'skills/deploy/agents/openai.yaml')).toBe(
      'policy:\n  allow_implicit_invocation: false\n',
    );
    expect(read(out, 'skills/agent-only-review/SKILL.md')).toBe(
      '---\nname: agent-only-review\ndescription: Does review.\n---\n# review\n',
    );
    expect(read(out, 'skills/agent-only-review/scripts/check.sh')).toBe('#!/bin/sh\nexit 0\n');
  });

  it('a host outside the model: source keys removed, nothing else changed, nothing reported', () => {
    writePlugin();
    const targets = ['cursor', 'gemini', 'kiro', 'open-plugins', 'vercel'] as const;
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets });
    expect(findings).toEqual([]);
    expect(hosts.map((host) => host.target)).toEqual(targets);
    for (const host of hosts) {
      expect(host.outcomes).toEqual([]);
      expect(host.findings).toEqual([]);
      const out = applyTo(host);
      expect(tree(out)).toEqual(tree(pluginDir));
      for (const name of ['deploy', 'triage', 'review', 'plain']) {
        expect(read(out, `skills/${name}/SKILL.md`)).toBe(skillMd(name));
      }
    }
  });

  it('removes both source keys from every SKILL.md of every host', () => {
    writePlugin();
    const targets = ['claude', 'codex', 'cursor', 'gemini', 'kiro', 'open-plugins', 'vercel'];
    const { hosts } = projectPluginForHosts({ pluginDir, targets: targets as HostTarget[] });
    for (const host of hosts) {
      const out = applyTo(host);
      for (const file of tree(out).filter((rel) => rel.endsWith('/SKILL.md'))) {
        expect(read(out, file)).not.toMatch(/^audience(-fallback)?:/m);
      }
    }
  });

  it('reports each targeted host once, in the order given, and no other host', () => {
    writePlugin();
    const { hosts } = projectPluginForHosts({
      pluginDir,
      targets: ['codex', 'claude', 'codex'],
    });
    expect(hosts.map((host) => host.target)).toEqual(['codex', 'claude']);
  });

  it('writes nothing to the plugin', () => {
    writePlugin();
    const before = tree(pluginDir).map((rel) => [rel, read(pluginDir, rel)]);
    projectPluginForHosts({ pluginDir, targets: ['claude', 'codex', 'gemini'] });
    expect(tree(pluginDir).map((rel) => [rel, read(pluginDir, rel)])).toEqual(before);
  });
});

describe('projectPluginForHosts: a plugin that states no audience', () => {
  it('needs no change on any host, and still reports each skill as native', () => {
    write(pluginDir, 'skills/plain/SKILL.md', skillMd('plain'));
    const { hosts, findings } = projectPluginForHosts({
      pluginDir,
      targets: ['claude', 'codex', 'cursor'],
    });
    expect(findings).toEqual([]);
    expect(hosts.map((host) => host.changes)).toEqual([[], [], []]);
    expect(summary(hostFor(hosts, 'claude').outcomes)).toEqual([['plain', 'native', []]]);
    expect(summary(hostFor(hosts, 'codex').outcomes)).toEqual([['plain', 'native', []]]);
    expect(hostFor(hosts, 'cursor').outcomes).toEqual([]);
  });

  it('has nothing to project without a skills directory', () => {
    write(pluginDir, '.claude-plugin/plugin.json', '{"name":"ops"}\n');
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
    expect(findings).toEqual([]);
    expect(hosts).toEqual([{ target: 'claude', changes: [], outcomes: [], findings: [] }]);
  });
});

describe('projectPluginForHosts: declarations that cannot be used', () => {
  it('reports an unrecognised audience as a hard source finding and emits the skill nowhere it could widen', () => {
    write(pluginDir, 'skills/plain/SKILL.md', skillMd('plain'));
    write(pluginDir, 'skills/deploy/SKILL.md', skillMd('deploy', 'audience: everyone\n'));
    const { hosts, findings } = projectPluginForHosts({
      pluginDir,
      targets: ['claude', 'codex'],
      plugin: 'renamed',
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      severity: 'hard',
      code: 'skill-audience-invalid',
      plugin: 'renamed',
    });
    expect(findings[0]?.message).toContain('"deploy"');
    for (const host of hosts) {
      expect(summary(host.outcomes)).toEqual([['plain', 'native', []]]);
      expect(tree(applyTo(host))).toEqual(['skills/plain/SKILL.md']);
    }
  });

  it('reports an unrecognised fallback on an agent-only skill as hard', () => {
    write(
      pluginDir,
      'skills/triage/SKILL.md',
      skillMd('triage', 'audience: agent\naudience-fallback: prefix\n'),
    );
    const { findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(findings.map((f) => [f.severity, f.code])).toEqual([['hard', 'skill-audience-invalid']]);
  });

  it('reports a fallback on another audience as a warning and still builds the skill', () => {
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: user\naudience-fallback: widen\n'),
    );
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(findings.map((f) => [f.severity, f.code])).toEqual([['soft', 'skill-audience-invalid']]);
    expect(summary(hostFor(hosts, 'codex').outcomes)).toEqual([['deploy', 'native', []]]);
  });

  it('reports unreadable frontmatter and leaves that skill untouched', () => {
    write(pluginDir, 'skills/broken/SKILL.md', '---\naudience: [user\n---\nBody.\n');
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude', 'cursor'] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: 'hard', code: 'schema-invalid', plugin: 'ops' });
    expect(findings[0]?.message).toContain('skills/broken/SKILL.md');
    expect(hosts.map((host) => [host.changes, host.outcomes])).toEqual([
      [[], []],
      [[], []],
    ]);
  });

  it('rejects a target it does not know', () => {
    write(pluginDir, 'skills/plain/SKILL.md', skillMd('plain'));
    expect(() => projectPluginForHosts({ pluginDir, targets: ['windsurf' as HostTarget] })).toThrow(
      'Unknown host target: windsurf',
    );
  });
});

describe('projectPluginForHosts: prefix failures fail the build for that host only (§5.1)', () => {
  it('a colliding prefixed name is a hard finding on Codex and none on Claude Code', () => {
    write(pluginDir, 'skills/agent-only-foo/SKILL.md', skillMd('agent-only-foo'));
    write(
      pluginDir,
      'skills/foo/SKILL.md',
      skillMd('foo', 'audience: agent\naudience-fallback: widen\n'),
    );
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude', 'codex'] });
    expect(findings).toEqual([]);
    expect(hostFor(hosts, 'claude').findings).toEqual([]);
    const hard = hostFor(hosts, 'codex').findings.filter((f) => f.severity === 'hard');
    expect(hard).toHaveLength(1);
    expect(hard[0]?.code).toBe('skill-audience-prefix-invalid');
    expect(hard[0]?.message).toContain('"foo"');
    expect(hard[0]?.message).toContain('"agent-only-foo"');
  });
});
