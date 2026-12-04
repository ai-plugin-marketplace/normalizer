/**
 * Integration tests for host projection: a plugin tree on disk, projected through the public entry
 * point, with the returned changes applied to a copy as a build would apply them.
 *
 * Expected values are written from the unified model:
 *
 * - §4: one outcome per feature per targeted host; `unavailable` is reported with `[omitted]`.
 * - §4.1: reports are scoped to targeted hosts only.
 * - §4.2: Cursor, Gemini CLI and Kiro are re-expressed against the model later, so no outcome is
 *   reported for them.
 * - §5.1: the audience table, the omission default with its warning, and the `agent-only-` prefix.
 * - §5.3: `audience` and `audience-fallback` exist only in the source.
 * - Outside the grid, a restricted skill is left out with a warning per skill and target; Vercel
 *   Skills installs from the authored source, so there it stays, with a warning that the
 *   restriction cannot be honoured.
 *
 * @see ../docs/specs/unified-model.md sections 4, 4.1, 4.2, 5.1 and 5.3
 * @see https://code.claude.com/docs/en/skills.md#control-who-invokes-a-skill
 * @see https://learn.chatgpt.com/docs/build-skills.md#optional-metadata
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadCapabilityGrid, targetGap } from './capability-grid/lookup.js';
import { hostForTarget, projectPluginForHosts } from './index.js';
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

/**
 * Applies a host's changes, in order, to a fresh copy of the plugin, as the change vocabulary
 * defines them: a write creates parent directories, a move's destination never exists, a removed
 * path exists, and an unknown kind is rejected. Links are copied as links. Returns the copy.
 */
function applyTo(host: HostProjection): string {
  const dest = path.join(workDir, `out-${host.target}`);
  fs.cpSync(pluginDir, dest, { recursive: true, verbatimSymlinks: true });
  const abs = (rel: string) => path.join(dest, ...rel.split('/'));
  const exists = (rel: string) => fs.lstatSync(abs(rel), { throwIfNoEntry: false }) !== undefined;
  for (const change of host.changes satisfies readonly HostFileChange[]) {
    switch (change.kind) {
      case 'write':
        write(dest, change.path, change.content);
        break;
      case 'remove':
        if (!exists(change.path)) throw new Error(`remove of a missing path: ${change.path}`);
        fs.rmSync(abs(change.path), { recursive: true });
        break;
      case 'move':
        if (exists(change.to)) throw new Error(`move onto an existing path: ${change.to}`);
        fs.renameSync(abs(change.from), abs(change.to));
        break;
      default:
        throw new Error(`unknown change kind: ${JSON.stringify(change satisfies never)}`);
    }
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
    expect(claude.host).toBe('claude-code');
    expect(claude.outcomes.every((o) => o.host === claude.host)).toBe(true);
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
    expect(codex.host).toBe('codex');
    expect(codex.outcomes.every((o) => o.host === codex.host)).toBe(true);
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

  it('a host outside the model: restricted skills left out with a warning each, no outcomes', () => {
    writePlugin();
    const targets = ['cursor', 'gemini', 'kiro', 'open-plugins'] as const;
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets });
    expect(findings).toEqual([]);
    expect(hosts.map((host) => host.target)).toEqual(targets);
    for (const host of hosts) {
      expect(host.host).toBeUndefined();
      expect(host.outcomes).toEqual([]);
      expect(host.findings.map((f) => [f.severity, f.code])).toEqual([
        ['soft', 'skill-audience-omitted'],
        ['soft', 'skill-audience-omitted'],
        ['soft', 'skill-audience-omitted'],
      ]);
      for (const [index, name] of ['deploy', 'review', 'triage'].entries()) {
        expect(host.findings[index]?.message).toContain(`"${name}"`);
      }
      const out = applyTo(host);
      expect(tree(out)).toEqual(['.claude-plugin/plugin.json', 'skills/plain/SKILL.md']);
      expect(read(out, 'skills/plain/SKILL.md')).toBe(skillMd('plain'));
    }
  });

  it('Vercel Skills: every skill kept, with a warning that each restriction cannot be honoured', () => {
    writePlugin();
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['vercel'] });
    expect(findings).toEqual([]);
    const vercel = hostFor(hosts, 'vercel');
    expect(vercel.host).toBeUndefined();
    expect(vercel.outcomes).toEqual([]);
    expect(vercel.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-audience-unenforced'],
      ['soft', 'skill-audience-unenforced'],
      ['soft', 'skill-audience-unenforced'],
    ]);
    // The warning quotes the gap the capability grid records for Vercel Skills.
    const gap = targetGap(loadCapabilityGrid(), 'vercel', 'skills.audience')?.gap;
    expect(gap).toBeDefined();
    for (const finding of vercel.findings) {
      expect(finding.message).toContain('Vercel');
      expect(finding.message).toContain('cannot be honoured');
      expect(finding.message).toContain(gap);
    }
    const out = applyTo(vercel);
    expect(tree(out)).toEqual(tree(pluginDir));
    for (const name of ['deploy', 'triage', 'review', 'plain']) {
      expect(read(out, `skills/${name}/SKILL.md`)).toBe(skillMd(name));
    }
  });

  it('removes both source keys from every SKILL.md of every host', () => {
    writePlugin();
    const targets = ['claude', 'codex', 'cursor', 'gemini', 'kiro', 'open-plugins', 'vercel'];
    const { hosts } = projectPluginForHosts({ pluginDir, targets: targets as HostTarget[] });
    for (const host of hosts) {
      const out = applyTo(host);
      for (const file of tree(out).filter((rel) => rel.endsWith('/SKILL.md'))) {
        expect(read(out, file)).not.toMatch(/^["']?audience(-fallback)?["']?\s*:/m);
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
    expect(hosts).toEqual([
      { target: 'claude', host: 'claude-code', changes: [], outcomes: [], findings: [] },
    ]);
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

describe('projectPluginForHosts: a declaration that could go unread is reported (§3)', () => {
  const HIDDEN = [
    [
      'a byte-order mark',
      '\uFEFF---\nname: deploy\ndescription: Does deploy.\naudience: user\n---\nBody.\n',
    ],
  ] as const;

  it.each(HIDDEN)('reads the declaration behind %s', (_label, content) => {
    write(pluginDir, 'skills/deploy/SKILL.md', content);
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude', 'vercel'] });
    expect(findings).toEqual([]);
    const out = applyTo(hostFor(hosts, 'claude'));
    expect(read(out, 'skills/deploy/SKILL.md')).toBe(
      '\uFEFF---\nname: deploy\ndescription: Does deploy.\ndisable-model-invocation: true\n---\nBody.\n',
    );
    expect(read(applyTo(hostFor(hosts, 'vercel')), 'skills/deploy/SKILL.md')).toBe(
      '\uFEFF---\nname: deploy\ndescription: Does deploy.\n---\nBody.\n',
    );
  });

  it.each([
    ['a blank line before the fence', '\n---\nname: deploy\naudience: user\n---\nBody.\n'],
    ['a fence that is never closed', '---\nname: deploy\naudience: user\n\nBody.\n'],
  ])('refuses %s instead of reading the skill as unrestricted', (_label, content) => {
    write(pluginDir, 'skills/deploy/SKILL.md', content);
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude', 'codex'] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: 'hard', code: 'schema-invalid', plugin: 'ops' });
    expect(findings[0]?.message).toContain('skills/deploy/SKILL.md');
    // No outcome claims the audience was honoured.
    expect(hosts.map((host) => host.outcomes)).toEqual([[], []]);
  });

  it('reports frontmatter that cannot be written without its audience key (a YAML alias)', () => {
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      '---\nname: deploy\naudience: &who user\nmetadata:\n  owner: *who\n---\nBody.\n',
    );
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude', 'gemini'] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: 'hard', code: 'source-unreadable' });
    expect(findings[0]?.message).toContain('skills/deploy/SKILL.md');
    expect(hosts.map((host) => [host.changes, host.outcomes])).toEqual([
      [[], []],
      [[], []],
    ]);
  });

  // The YAML reader accepts a no-break space in an anchor name; the writer refuses it.
  it.each([
    ['with', 'audience: both\n'],
    ['without', ''],
  ])(
    'reports an anchor name YAML cannot write, %s an audience key, and projects the other skills',
    (_label, audience) => {
      write(
        pluginDir,
        'skills/deploy/SKILL.md',
        skillMd('deploy', `${audience}x-label: &two\u00A0words test\n`),
      );
      write(pluginDir, 'skills/review/SKILL.md', skillMd('review', 'audience: user\n'));
      const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        severity: 'hard',
        code: 'source-unreadable',
        plugin: 'ops',
      });
      expect(findings[0]?.message).toBe(
        'skills/deploy/SKILL.md: the frontmatter cannot be written without its audience keys (Anchor must not contain whitespace or control characters: "two\u00A0words")',
      );
      // The other skill is still projected: Codex turns implicit invocation off beside it.
      const codex = hostFor(hosts, 'codex');
      expect(codex.outcomes.map((outcome) => [outcome.subject, outcome.implementation])).toEqual([
        ['review', 'native'],
      ]);
      expect(
        codex.changes.map((change) => [change.kind, 'path' in change ? change.path : '']),
      ).toEqual([
        ['write', 'skills/review/SKILL.md'],
        ['write', 'skills/review/agents/openai.yaml'],
      ]);
    },
  );

  // A `!!set` is written without its values, so an anchor on one is not written either.
  it('reports an alias to an anchor on a set value, which is not written', () => {
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: both\nx-set: !!set { k: &skipped null }\nx-ref: *skipped\n'),
    );
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(findings).toEqual([
      expect.objectContaining({
        severity: 'hard',
        code: 'source-unreadable',
        message:
          'skills/deploy/SKILL.md: the frontmatter cannot be written without its audience keys (Unresolved alias (the anchor must be set before the alias): skipped)',
      }),
    ]);
    expect(hostFor(hosts, 'codex').changes).toEqual([]);
  });

  it('accepts an anchor name YAML cannot write on a set value, which is not written', () => {
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: both\nx-set: !!set { k: &two\u00A0words null }\n'),
    );
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(findings).toEqual([]);
    expect(hostFor(hosts, 'codex').changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content:
          '---\nname: deploy\ndescription: Does deploy.\nx-set: !!set { k }\n---\n# deploy\n',
      },
    ]);
  });

  it('accepts an anchor name YAML cannot write on frontmatter left without keys', () => {
    // Frontmatter without keys is written as empty fences, so its anchor is not written.
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      '---\n&two\u00A0words { audience: user }\n---\nBody.\n',
    );
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(findings).toEqual([]);
    const codex = hostFor(hosts, 'codex');
    expect(codex.changes).toEqual([
      { kind: 'write', path: 'skills/deploy/SKILL.md', content: '---\n---\nBody.\n' },
      {
        kind: 'write',
        path: 'skills/deploy/agents/openai.yaml',
        content: 'policy:\n  allow_implicit_invocation: false\n',
      },
    ]);
    expect(codex.outcomes.map((outcome) => [outcome.subject, outcome.implementation])).toEqual([
      ['deploy', 'native'],
    ]);
  });

  // A mapping tagged !!int is written as a number (.nan), without its contents.
  it('reports an alias to an anchor inside a mapping written as a number', () => {
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: both\nx-int: !!int { k: &skipped 1 }\nx-ref: *skipped\n'),
    );
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(findings).toEqual([
      expect.objectContaining({
        severity: 'hard',
        code: 'source-unreadable',
        message:
          'skills/deploy/SKILL.md: the frontmatter cannot be written without its audience keys (Unresolved alias (the anchor must be set before the alias): skipped)',
      }),
    ]);
    expect(hostFor(hosts, 'codex').changes).toEqual([]);
  });

  it('accepts an anchor name YAML cannot write inside a mapping written as a number', () => {
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: both\nx-int: !!int { k: &two\u00A0words 1 }\n'),
    );
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(findings).toEqual([]);
    expect(hostFor(hosts, 'codex').changes.map((change) => change.kind)).toEqual(['write']);
  });

  it.skipIf(process.getuid?.() === 0)('reports a SKILL.md it has no permission to read', () => {
    write(pluginDir, 'skills/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
    const file = path.join(pluginDir, 'skills', 'deploy', 'SKILL.md');
    fs.chmodSync(file, 0o000);
    try {
      const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({ severity: 'hard', code: 'source-unreadable' });
      expect(findings[0]?.message).toContain('skills/deploy/SKILL.md');
    } finally {
      fs.chmodSync(file, 0o644);
    }
  });

  it.each([
    ['skills/group/deploy/SKILL.md', 'hard'],
    ['SKILL.md', 'hard'],
    ['more-skills/deploy/SKILL.md', 'hard'],
    ['extra/deploy/SKILL.md', 'soft'],
    ['tests/fixtures/x/SKILL.md', 'soft'],
  ] as const)(
    'reports an audience stated in %s, where skills are not read, as %s',
    (location, severity) => {
      // A host manifest names `more-skills` as a further skills directory.
      write(
        pluginDir,
        '.claude-plugin/plugin.json',
        '{"name":"ops","skills":["./more-skills/"]}\n',
      );
      write(pluginDir, location, skillMd('deploy', 'audience: user\n'));
      write(pluginDir, 'skills/plain/SKILL.md', skillMd('plain'));
      const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        severity,
        code: 'skill-location-unsupported',
        plugin: 'ops',
      });
      expect(findings[0]?.message).toContain(location);
      expect(summary(hostFor(hosts, 'claude').outcomes)).toEqual([['plain', 'native', []]]);
    },
  );

  describe('a host manifest that links out of the plugin', () => {
    /** Links `.codex-plugin/plugin.json` to a manifest outside the plugin holding `manifest`. */
    function linkManifestOutside(manifest: string): void {
      fs.writeFileSync(path.join(workDir, 'plugin.json'), manifest);
      fs.mkdirSync(path.join(pluginDir, '.codex-plugin'), { recursive: true });
      fs.symlinkSync(
        path.join(workDir, 'plugin.json'),
        path.join(pluginDir, '.codex-plugin', 'plugin.json'),
      );
    }

    const MISPLACED = {
      severity: 'hard',
      code: 'skill-location-unsupported',
      plugin: 'ops',
      message:
        "extra/deploy/SKILL.md states an audience, but only skills/<name>/SKILL.md is read: the audience would not be enforced, and its keys would stay in every host's output",
      hint: 'move the skill to skills/<name>/SKILL.md, or remove its audience and audience-fallback keys',
    };

    it('keeps an audience in a directory it names a hard finding', () => {
      linkManifestOutside('{"name":"ops","skills":["./extra/"]}\n');
      write(pluginDir, 'extra/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
      const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
      expect(findings).toEqual([MISPLACED]);
    });

    it('is not read, and counts as naming every directory, whatever it states', () => {
      // Read, this manifest would name no skills directory and the finding would be soft.
      linkManifestOutside('{"name":"ops"}\n');
      write(pluginDir, 'extra/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
      const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
      expect(findings).toEqual([MISPLACED]);
    });

    it.skipIf(process.getuid?.() === 0)(
      'counts as naming every directory when its target outside cannot even be looked at',
      () => {
        const locked = path.join(workDir, 'locked');
        fs.mkdirSync(locked);
        fs.writeFileSync(path.join(locked, 'plugin.json'), '{"name":"ops"}\n');
        fs.mkdirSync(path.join(pluginDir, '.codex-plugin'), { recursive: true });
        fs.symlinkSync(
          path.join(locked, 'plugin.json'),
          path.join(pluginDir, '.codex-plugin', 'plugin.json'),
        );
        write(pluginDir, 'extra/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
        fs.chmodSync(locked, 0o000);
        try {
          const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
          expect(findings).toEqual([MISPLACED]);
        } finally {
          fs.chmodSync(locked, 0o755);
        }
      },
    );

    it.each([
      ['dangles inside the plugin', '../missing.json'],
      ['loops inside the plugin', 'plugin.json'],
    ])('names nothing when the link %s, as a missing manifest', (_label, target) => {
      fs.mkdirSync(path.join(pluginDir, '.codex-plugin'), { recursive: true });
      fs.symlinkSync(target, path.join(pluginDir, '.codex-plugin', 'plugin.json'));
      write(pluginDir, 'extra/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
      const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
      expect(findings).toEqual([{ ...MISPLACED, severity: 'soft' }]);
    });

    it.each([
      ['an alias of the plugin', 'alias', '', 'alias/.codex-plugin/plugin.json'],
      ['an alias of its manifest directory', 'alias', '.codex-plugin', 'alias/plugin.json'],
    ])(
      'names nothing when the link loops back into the plugin through %s',
      (_label, aliasName, aliasTarget, linkTarget) => {
        // The alias lies outside the plugin, but the link lands back on itself inside it.
        fs.mkdirSync(path.join(pluginDir, '.codex-plugin'), { recursive: true });
        fs.symlinkSync(path.join(pluginDir, aliasTarget), path.join(workDir, aliasName));
        fs.symlinkSync(
          path.join(workDir, linkTarget),
          path.join(pluginDir, '.codex-plugin', 'plugin.json'),
        );
        write(pluginDir, 'extra/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
        const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
        expect(findings).toEqual([{ ...MISPLACED, severity: 'soft' }]);
      },
    );

    it('names nothing when the link dangles inside the plugin after a linked directory and ..', () => {
      // Physically deep/a/../.. is the plugin root; as text, dirlink/../.. would leave it.
      fs.mkdirSync(path.join(pluginDir, 'deep', 'a'), { recursive: true });
      fs.symlinkSync('deep/a', path.join(pluginDir, 'dirlink'));
      fs.mkdirSync(path.join(pluginDir, '.codex-plugin'), { recursive: true });
      fs.symlinkSync(
        '../dirlink/../../missing.json',
        path.join(pluginDir, '.codex-plugin', 'plugin.json'),
      );
      write(pluginDir, 'extra/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
      const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
      expect(findings).toEqual([{ ...MISPLACED, severity: 'soft' }]);
    });

    it.each([
      ['outside the plugin, so the manifest leads outside', 'hard', true],
      ['inside the plugin, so the manifest leads nowhere', 'soft', false],
    ] as const)(
      'follows a dangling link along the way: one to a missing directory %s',
      (_label, severity, outside) => {
        // .codex-plugin/plugin.json -> ../bridge/plugin.json, and bridge -> a missing directory.
        const missing = outside ? path.join(workDir, 'missing-dir') : 'missing-dir';
        fs.mkdirSync(path.join(pluginDir, '.codex-plugin'), { recursive: true });
        fs.symlinkSync(missing, path.join(pluginDir, 'bridge'));
        fs.symlinkSync(
          '../bridge/plugin.json',
          path.join(pluginDir, '.codex-plugin', 'plugin.json'),
        );
        write(pluginDir, 'extra/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
        const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
        expect(findings).toEqual([{ ...MISPLACED, severity }]);
      },
    );

    it('adds no finding to a plugin without misplaced skills', () => {
      linkManifestOutside('{"name":"ops","skills":["./extra/"]}\n');
      write(pluginDir, 'skills/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
      write(pluginDir, 'extra/notes/SKILL.md', skillMd('notes'));
      const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
      expect(findings).toEqual([]);
      expect(summary(hostFor(hosts, 'claude').outcomes)).toEqual([['deploy', 'native', []]]);
    });
  });

  it.skipIf(process.getuid?.() === 0)(
    'warns about a directory it cannot search for misplaced skills',
    () => {
      write(pluginDir, 'extra/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
      const closed = path.join(pluginDir, 'extra');
      fs.chmodSync(closed, 0o000);
      try {
        const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({ severity: 'soft', code: 'source-unreadable' });
        expect(findings[0]?.message).toContain('extra');
      } finally {
        fs.chmodSync(closed, 0o755);
      }
    },
  );

  it('does not report a SKILL.md elsewhere that states no audience, or one in a dependency', () => {
    write(pluginDir, 'skills/group/deploy/SKILL.md', skillMd('deploy'));
    write(pluginDir, 'node_modules/dep/SKILL.md', skillMd('dep', 'audience: user\n'));
    expect(projectPluginForHosts({ pluginDir, targets: ['claude'] }).findings).toEqual([]);
  });

  it('reports two skills that state the same name, naming both directories', () => {
    write(pluginDir, 'skills/a/SKILL.md', skillMd('same'));
    write(pluginDir, 'skills/b/SKILL.md', skillMd('same'));
    const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: 'hard', code: 'skill-name-duplicate' });
    expect(findings[0]?.message).toContain('"same"');
    expect(findings[0]?.message).toContain('skills/a');
    expect(findings[0]?.message).toContain('skills/b');
  });

  it('reports a hand-written host key that contradicts the declaration on Claude Code', () => {
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: user\nuser-invocable: false\n'),
    );
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude', 'codex'] });
    expect(findings).toEqual([]);
    expect(hostFor(hosts, 'claude').findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-audience-conflict'],
    ]);
    // Codex does not read the key: the user, whom it would keep out, can invoke the skill there.
    const codex = hostFor(hosts, 'codex');
    expect(codex.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-audience-conflict'],
    ]);
    expect(codex.findings[0]?.message).toContain('skill "deploy" on Codex');
    expect(codex.findings[0]?.message).toContain('"user-invocable"');
  });

  it('reports that contradiction on Codex when Codex is the only target', () => {
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: user\nuser-invocable: false\n'),
    );
    const { hosts } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(hostFor(hosts, 'codex').findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-audience-conflict'],
    ]);
  });

  describe('a hand-written disable-model-invocation: true with no audience (§4.1)', () => {
    beforeEach(() => {
      write(
        pluginDir,
        'skills/deploy/SKILL.md',
        skillMd('deploy', 'disable-model-invocation: true\n'),
      );
    });

    it('is not reported for a plugin built for Claude Code alone', () => {
      const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
      expect(findings).toEqual([]);
      expect(hostFor(hosts, 'claude').findings).toEqual([]);
      expect(hostFor(hosts, 'claude').changes).toEqual([]);
    });

    it('is not reported when Claude Code is not targeted', () => {
      const { hosts, findings } = projectPluginForHosts({
        pluginDir,
        targets: ['cursor', 'codex'],
      });
      expect(findings).toEqual([]);
      expect(hosts.map((host) => host.findings)).toEqual([[], []]);
    });

    it('is reported on another targeted host that does not carry it, when Claude Code is targeted too', () => {
      const { hosts, findings } = projectPluginForHosts({
        pluginDir,
        targets: ['claude', 'codex', 'gemini'],
      });
      expect(findings).toEqual([]);
      expect(hostFor(hosts, 'claude').findings).toEqual([]);
      const gemini = hostFor(hosts, 'gemini');
      expect(gemini.findings.map((f) => [f.severity, f.code])).toEqual([
        ['soft', 'skill-audience-conflict'],
      ]);
      expect(gemini.findings[0]?.message).toContain('"deploy" on Gemini CLI');
      // Codex carries the key in its own form (§5.3), so the restriction holds there too.
      expect(hostFor(hosts, 'codex').findings).toEqual([]);
    });
  });

  it('rejects a plugin directory that does not exist', () => {
    expect(() =>
      projectPluginForHosts({ pluginDir: path.join(workDir, 'missing'), targets: ['claude'] }),
    ).toThrow(/does not exist/);
  });
});

describe('projectPluginForHosts: links (the Codex docs: symlinked skill folders are followed)', () => {
  it('projects a skill directory that is a link to a directory inside the plugin', () => {
    write(pluginDir, 'shared/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
    fs.mkdirSync(path.join(pluginDir, 'skills'), { recursive: true });
    fs.symlinkSync('../shared/deploy', path.join(pluginDir, 'skills', 'deploy'));
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude', 'codex'] });
    expect(findings).toEqual([]);
    expect(summary(hostFor(hosts, 'claude').outcomes)).toEqual([['deploy', 'native', []]]);
    expect(read(applyTo(hostFor(hosts, 'claude')), 'skills/deploy/SKILL.md')).toBe(
      '---\nname: deploy\ndescription: Does deploy.\ndisable-model-invocation: true\n---\n# deploy\n',
    );
    expect(read(applyTo(hostFor(hosts, 'codex')), 'skills/deploy/agents/openai.yaml')).toBe(
      'policy:\n  allow_implicit_invocation: false\n',
    );
  });

  it('refuses a skill directory that is a link out of the plugin', () => {
    const outside = path.join(workDir, 'outside', 'deploy');
    write(outside, 'SKILL.md', skillMd('deploy', 'audience: user\n'));
    fs.mkdirSync(path.join(pluginDir, 'skills'), { recursive: true });
    fs.symlinkSync(outside, path.join(pluginDir, 'skills', 'deploy'));
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude', 'codex'] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      severity: 'hard',
      code: 'source-unreadable',
      plugin: 'ops',
    });
    expect(findings[0]?.message).toContain('skills/deploy');
    expect(hosts.map((host) => [host.changes, host.outcomes])).toEqual([
      [[], []],
      [[], []],
    ]);
  });

  it('refuses a SKILL.md that is a link, so that no write lands on the link target', () => {
    const outside = path.join(workDir, 'outside.md');
    fs.writeFileSync(outside, skillMd('deploy', 'audience: user\n'));
    fs.mkdirSync(path.join(pluginDir, 'skills', 'deploy'), { recursive: true });
    fs.symlinkSync(outside, path.join(pluginDir, 'skills', 'deploy', 'SKILL.md'));
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: 'hard', code: 'source-unreadable' });
    expect(findings[0]?.message).toContain('skills/deploy/SKILL.md');
    expect(hostFor(hosts, 'claude').changes).toEqual([]);
  });

  it.each([
    [
      'a link',
      (dir: string) => {
        fs.writeFileSync(path.join(workDir, 'policy.yaml'), 'interface: {}\n');
        fs.mkdirSync(path.join(dir, 'agents'));
        fs.symlinkSync(path.join(workDir, 'policy.yaml'), path.join(dir, 'agents', 'openai.yaml'));
      },
    ],
    [
      'a directory',
      (dir: string) => fs.mkdirSync(path.join(dir, 'agents', 'openai.yaml'), { recursive: true }),
    ],
    [
      'under an agents entry that is a file',
      (dir: string) => {
        fs.writeFileSync(path.join(dir, 'agents'), '');
      },
    ],
  ])('fails Codex, and writes nothing, when agents/openai.yaml is %s', (_label, arrange) => {
    write(pluginDir, 'skills/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
    arrange(path.join(pluginDir, 'skills', 'deploy'));
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude', 'codex'] });
    expect(findings).toEqual([]);
    const codex = hostFor(hosts, 'codex');
    expect(codex.findings).toHaveLength(1);
    expect(codex.findings[0]).toMatchObject({ severity: 'hard', code: 'source-unreadable' });
    expect(codex.findings[0]?.message).toContain('skills/deploy/agents/openai.yaml');
    expect(codex.changes.some((change) => change.kind === 'write')).toBe(false);
    // Claude Code does not use the file, so it is unaffected.
    expect(hostFor(hosts, 'claude').findings).toEqual([]);
  });
});

it('fails Codex, saying the file does not resolve within the plugin, when agents/openai.yaml is a link that loops', () => {
  write(pluginDir, 'skills/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
  fs.mkdirSync(path.join(pluginDir, 'skills', 'deploy', 'agents'));
  fs.symlinkSync('openai.yaml', path.join(pluginDir, 'skills', 'deploy', 'agents', 'openai.yaml'));
  const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
  expect(findings).toEqual([]);
  const codex = hostFor(hosts, 'codex');
  expect(codex.findings).toHaveLength(1);
  expect(codex.findings[0]).toMatchObject({ severity: 'hard', code: 'source-unreadable' });
  expect(codex.findings[0]?.message).toContain(
    'skills/deploy/agents/openai.yaml does not resolve within the plugin',
  );
  expect(codex.changes.some((change) => change.kind === 'write')).toBe(false);
});

describe('projectPluginForHosts: every change list can be applied (§5.1 directory renames)', () => {
  const WIDEN = 'audience: agent\naudience-fallback: widen\n';

  it('two widened skills, one named as the other is prefixed', () => {
    write(pluginDir, 'skills/a/SKILL.md', skillMd('a', WIDEN));
    write(pluginDir, 'skills/agent-only-a/SKILL.md', skillMd('agent-only-a', WIDEN));
    const codex = hostFor(projectPluginForHosts({ pluginDir, targets: ['codex'] }).hosts, 'codex');
    expect(codex.findings.filter((f) => f.severity === 'hard')).toEqual([]);
    const out = applyTo(codex);
    expect(tree(out)).toEqual([
      'skills/agent-only-a/SKILL.md',
      'skills/agent-only-agent-only-a/SKILL.md',
    ]);
    expect(read(out, 'skills/agent-only-a/SKILL.md')).toBe(
      '---\nname: agent-only-a\ndescription: Does a.\n---\n# a\n',
    );
    expect(read(out, 'skills/agent-only-agent-only-a/SKILL.md')).toBe(
      '---\nname: agent-only-agent-only-a\ndescription: Does agent-only-a.\n---\n# agent-only-a\n',
    );
  });

  it('a directory without a SKILL.md already has the prefixed name: the build fails for Codex', () => {
    write(pluginDir, 'skills/a/SKILL.md', skillMd('a', WIDEN));
    write(pluginDir, 'skills/agent-only-a/notes.txt', 'assets only\n');
    const codex = hostFor(projectPluginForHosts({ pluginDir, targets: ['codex'] }).hosts, 'codex');
    const hard = codex.findings.filter((f) => f.severity === 'hard');
    expect(hard).toHaveLength(1);
    expect(hard[0]?.code).toBe('skill-audience-prefix-invalid');
    expect(hard[0]?.message).toContain('"a"');
    expect(hard[0]?.message).toContain('skills/agent-only-a');
    // The list still applies, and leaves the other directory alone.
    expect(tree(applyTo(codex))).toEqual(['skills/agent-only-a/notes.txt']);
  });

  it('the prefixed name belongs to a skill with an unusable declaration: that skill is removed first', () => {
    write(pluginDir, 'skills/a/SKILL.md', skillMd('a', WIDEN));
    write(
      pluginDir,
      'skills/agent-only-a/SKILL.md',
      skillMd('agent-only-a', 'audience: everyone\n'),
    );
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(findings.map((f) => [f.severity, f.code])).toEqual([['hard', 'skill-audience-invalid']]);
    const out = applyTo(hostFor(hosts, 'codex'));
    expect(tree(out)).toEqual(['skills/agent-only-a/SKILL.md']);
    // What is at that path is the widened skill, not the one with the unusable declaration.
    expect(read(out, 'skills/agent-only-a/SKILL.md')).toBe(
      '---\nname: agent-only-a\ndescription: Does a.\n---\n# a\n',
    );
  });

  it('the prefixed name belongs to a skill with unreadable frontmatter: the build fails for Codex', () => {
    write(pluginDir, 'skills/a/SKILL.md', skillMd('a', WIDEN));
    write(pluginDir, 'skills/agent-only-a/SKILL.md', '---\nname: [unclosed\n---\nBody.\n');
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(findings.map((f) => [f.severity, f.code])).toEqual([['hard', 'schema-invalid']]);
    const codex = hostFor(hosts, 'codex');
    expect(codex.findings.filter((f) => f.severity === 'hard').map((f) => f.code)).toEqual([
      'skill-audience-prefix-invalid',
    ]);
    const out = applyTo(codex);
    expect(tree(out)).toEqual(['skills/agent-only-a/SKILL.md']);
    expect(read(out, 'skills/agent-only-a/SKILL.md')).toBe('---\nname: [unclosed\n---\nBody.\n');
  });
});

/** Whether file names in the temporary directory are looked up regardless of case. */
function caseInsensitiveTemp(): boolean {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'case-probe-'));
  try {
    fs.writeFileSync(path.join(dir, 'probe'), '');
    return fs.existsSync(path.join(dir, 'PROBE'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('projectPluginForHosts: known names are looked up as the file system looks them up', () => {
  it.runIf(caseInsensitiveTemp())(
    'reads a lower-case skill.md as the skill on a case-insensitive file system',
    () => {
      write(pluginDir, 'skills/deploy/skill.md', skillMd('deploy', 'audience: user\n'));
      const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
      expect(findings).toEqual([]);
      expect(summary(hostFor(hosts, 'claude').outcomes)).toEqual([['deploy', 'native', []]]);
    },
  );

  it.runIf(caseInsensitiveTemp())(
    'keeps what an upper-case AGENTS/OPENAI.YAML states on a case-insensitive file system',
    () => {
      write(pluginDir, 'skills/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
      write(pluginDir, 'skills/deploy/AGENTS/OPENAI.YAML', 'interface:\n  display_name: Deploy\n');
      const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
      expect(findings).toEqual([]);
      const policy = hostFor(hosts, 'codex').changes.find(
        (change) => change.kind === 'write' && change.path.endsWith('openai.yaml'),
      );
      expect(policy).toBeDefined();
      expect(policy?.kind === 'write' && policy.content).toContain('display_name: Deploy');
      expect(policy?.kind === 'write' && policy.content).toContain(
        'allow_implicit_invocation: false',
      );
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    'reports every entry under a skills directory that can be listed but not searched',
    () => {
      write(pluginDir, 'skills/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
      write(pluginDir, 'skills/README.md', '# Skills\n');
      const dir = path.join(pluginDir, 'skills');
      fs.chmodSync(dir, 0o444);
      try {
        const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
        // What the listing says an entry is cannot be checked, so each one is reported.
        expect(findings.map((f) => [f.severity, f.code, f.message.split(':')[0]])).toEqual([
          ['hard', 'source-unreadable', 'skills/README.md/SKILL.md'],
          ['hard', 'source-unreadable', 'skills/deploy/SKILL.md'],
          ['soft', 'source-unreadable', 'skills/deploy'],
        ]);
        expect(hostFor(hosts, 'claude').outcomes).toEqual([]);
      } finally {
        fs.chmodSync(dir, 0o755);
      }
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    'reads a skill whose directory can be searched but not listed, and warns that it was not searched',
    () => {
      write(pluginDir, 'skills/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
      const dir = path.join(pluginDir, 'skills', 'deploy');
      fs.chmodSync(dir, 0o111);
      try {
        const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({ severity: 'soft', code: 'source-unreadable' });
        expect(findings[0]?.message).toContain('skills/deploy');
        expect(summary(hostFor(hosts, 'claude').outcomes)).toEqual([['deploy', 'native', []]]);
      } finally {
        fs.chmodSync(dir, 0o755);
      }
    },
  );
});

describe('projectPluginForHosts: names and paths as the file system reads them', () => {
  it.skipIf(process.platform === 'win32')(
    'reads a skill whose directory name holds backslashes and dots, which POSIX allows',
    () => {
      write(pluginDir, 'skills/drafts\\..\\docs/SKILL.md', skillMd('docs', 'audience: user\n'));
      const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
      expect(findings).toEqual([]);
      expect(summary(hostFor(hosts, 'claude').outcomes)).toEqual([['docs', 'native', []]]);
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    'names a SKILL.md it cannot look up in a linked skill directory by its path through skills/',
    () => {
      write(pluginDir, 'shared/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
      fs.mkdirSync(path.join(pluginDir, 'skills'));
      fs.symlinkSync('../shared/deploy', path.join(pluginDir, 'skills', 'deploy'));
      const target = path.join(pluginDir, 'shared', 'deploy');
      fs.chmodSync(target, 0o444);
      try {
        const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({
          severity: 'hard',
          code: 'source-unreadable',
          hint: 'check its permissions',
        });
        expect(findings[0]?.message).toMatch(
          /^skills\/deploy\/SKILL\.md: could not be read \(EACCES: .*\/skills\/deploy\/SKILL\.md'\)$/,
        );
      } finally {
        fs.chmodSync(target, 0o755);
      }
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    'names a SKILL.md it cannot open in a linked skill directory by its path through skills/',
    () => {
      write(pluginDir, 'shared/deploy/SKILL.md', skillMd('deploy'));
      fs.mkdirSync(path.join(pluginDir, 'skills'));
      fs.symlinkSync('../shared/deploy', path.join(pluginDir, 'skills', 'deploy'));
      const file = path.join(pluginDir, 'shared', 'deploy', 'SKILL.md');
      fs.chmodSync(file, 0o000);
      try {
        const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
        expect(findings.map((f) => [f.severity, f.code, f.message])).toEqual([
          [
            'hard',
            'source-unreadable',
            expect.stringMatching(
              /^skills\/deploy\/SKILL\.md: could not be read \(EACCES: .*'.*\/ops\/skills\/deploy\/SKILL\.md'\)$/,
            ),
          ],
        ]);
      } finally {
        fs.chmodSync(file, 0o644);
      }
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    'names a linked skills directory it cannot list by its own path',
    () => {
      write(pluginDir, 'shared/skills/deploy/SKILL.md', skillMd('deploy'));
      fs.symlinkSync('shared/skills', path.join(pluginDir, 'skills'));
      const target = path.join(pluginDir, 'shared', 'skills');
      // Searchable, so the link resolves, but not readable, so it cannot be listed.
      fs.chmodSync(target, 0o111);
      try {
        const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
        expect(findings.map((f) => [f.severity, f.code, f.message])).toContainEqual([
          'hard',
          'source-unreadable',
          expect.stringMatching(/^skills: could not be read \(EACCES: .*'.*\/ops\/skills'\)$/),
        ]);
      } finally {
        fs.chmodSync(target, 0o755);
      }
    },
  );
});

describe('projectPluginForHosts: entries under skills/ that are not skills', () => {
  it('ignores a link to a file outside the plugin', () => {
    fs.writeFileSync(path.join(workDir, 'LICENSE'), 'MIT\n');
    write(pluginDir, 'skills/plain/SKILL.md', skillMd('plain'));
    fs.symlinkSync(path.join(workDir, 'LICENSE'), path.join(pluginDir, 'skills', 'LICENSE'));
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
    expect(findings).toEqual([]);
    expect(summary(hostFor(hosts, 'claude').outcomes)).toEqual([['plain', 'native', []]]);
  });

  it('reports a skills directory that is a looping link as not resolving within the plugin', () => {
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.symlinkSync('skills', path.join(pluginDir, 'skills'));
    const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
    expect(findings).toEqual([
      {
        severity: 'hard',
        code: 'source-unreadable',
        plugin: 'ops',
        message: 'skills: does not resolve within the plugin, so its skills are not read',
        hint: 'keep the skills directory inside the plugin',
      },
    ]);
  });

  it('reports a dangling link, saying that it is dangling', () => {
    write(pluginDir, 'skills/plain/SKILL.md', skillMd('plain'));
    fs.symlinkSync('../nowhere', path.join(pluginDir, 'skills', 'gone'));
    const { findings } = projectPluginForHosts({ pluginDir, targets: ['claude'] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: 'hard', code: 'source-unreadable' });
    expect(findings[0]?.message).toContain('skills/gone');
    expect(findings[0]?.message).toContain('dangling');
  });
});

describe('projectPluginForHosts: change lists apply on a case-insensitive file system', () => {
  const WIDEN = 'audience: agent\naudience-fallback: widen\n';

  it('a directory that differs from the prefixed name only in case fails the build for Codex', () => {
    write(pluginDir, 'skills/a/SKILL.md', skillMd('a', WIDEN));
    write(pluginDir, 'skills/Agent-Only-A/notes.txt', 'assets only\n');
    const codex = hostFor(projectPluginForHosts({ pluginDir, targets: ['codex'] }).hosts, 'codex');
    const hard = codex.findings.filter((f) => f.severity === 'hard');
    expect(hard).toHaveLength(1);
    expect(hard[0]?.code).toBe('skill-audience-prefix-invalid');
    expect(hard[0]?.message).toContain('"a"');
    expect(hard[0]?.message).toContain('skills/Agent-Only-A');
    expect(summary(codex.outcomes)).toEqual([['a', 'unavailable', ['omitted']]]);
    expect(tree(applyTo(codex))).toEqual(['skills/Agent-Only-A/notes.txt']);
  });
});

describe('projectPluginForHosts: two entries under skills/ that are one directory', () => {
  const WIDEN = 'audience: agent\naudience-fallback: widen\n';
  const ALL: HostTarget[] = ['claude', 'codex', 'cursor'];

  /** Asserts one hard finding naming both entries, no outcomes, and change lists that apply. */
  function expectEntangled(first: string, second: string): void {
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ALL });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      severity: 'hard',
      code: 'source-unreadable',
      plugin: 'ops',
    });
    expect(findings[0]?.message).toContain(first);
    expect(findings[0]?.message).toContain(second);
    for (const host of hosts) {
      expect(host.outcomes).toEqual([]);
      expect(host.changes).toEqual([]);
      applyTo(host);
    }
  }

  it('a skill and a link to it', () => {
    write(pluginDir, 'skills/a/SKILL.md', `---\ndescription: Does a.\n${WIDEN}---\nBody.\n`);
    fs.symlinkSync('a', path.join(pluginDir, 'skills', 'b'));
    expectEntangled('skills/a', 'skills/b');
  });

  it('two links to one directory elsewhere in the plugin', () => {
    write(pluginDir, 'shared/x/SKILL.md', `---\ndescription: Does x.\n${WIDEN}---\nBody.\n`);
    fs.mkdirSync(path.join(pluginDir, 'skills'));
    fs.symlinkSync('../shared/x', path.join(pluginDir, 'skills', 'p'));
    fs.symlinkSync('../shared/x', path.join(pluginDir, 'skills', 'q'));
    expectEntangled('skills/p', 'skills/q');
  });

  it('a link into a skill directory whose SKILL.md cannot be read', () => {
    write(pluginDir, 'skills/parent/deploy/SKILL.md', skillMd('deploy', WIDEN));
    fs.symlinkSync('SKILL.md', path.join(pluginDir, 'skills', 'parent', 'SKILL.md'));
    fs.symlinkSync('parent/deploy', path.join(pluginDir, 'skills', 'deploy'));
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ALL });
    expect(findings.map((f) => [f.severity, f.code, f.message])).toEqual([
      [
        'hard',
        'source-unreadable',
        'skills/parent/SKILL.md: is not a regular file, so the skill is not read',
      ],
      [
        'hard',
        'source-unreadable',
        'skills/deploy and skills/parent: skills/deploy resolves to a directory inside skills/parent, so the two cannot be built independently; neither is read',
      ],
    ]);
    for (const host of hosts) {
      expect(host.outcomes).toEqual([]);
      expect(host.changes).toEqual([]);
    }
  });

  it('a link that resolves inside another skill', () => {
    write(pluginDir, 'skills/a/SKILL.md', skillMd('a', WIDEN));
    write(pluginDir, 'skills/a/sub/SKILL.md', skillMd('sub'));
    fs.symlinkSync('a/sub', path.join(pluginDir, 'skills', 'c'));
    expectEntangled('skills/a', 'skills/c');
  });
});

describe('hostForTarget', () => {
  // The table on HostTarget: claude is claude-code, codex is codex; the rest are not in the model.
  it('maps each target to its host in the unified model', () => {
    expect(hostForTarget('claude')).toBe('claude-code');
    expect(hostForTarget('codex')).toBe('codex');
    for (const target of ['cursor', 'gemini', 'kiro', 'open-plugins', 'vercel'] as const) {
      expect(hostForTarget(target)).toBeUndefined();
    }
  });

  it('is the host every projection and outcome reports', () => {
    write(pluginDir, 'skills/deploy/SKILL.md', skillMd('deploy', 'audience: user\n'));
    const targets = ['claude', 'codex', 'cursor', 'vercel'] as const;
    for (const host of projectPluginForHosts({ pluginDir, targets }).hosts) {
      expect(host.host).toBe(hostForTarget(host.target));
      for (const outcome of host.outcomes) {
        expect(outcome.host).toBe(hostForTarget(host.target));
      }
    }
  });

  it('rejects a target that is not a HostTarget', () => {
    expect(() => hostForTarget('windsurf' as HostTarget)).toThrow('Unknown host target: windsurf');
  });
});

// §5.3: each frontmatter key is kept, relocated or removed per host. Codex reads its invocation
// policy from `agents/openai.yaml` beside the skill, not from `SKILL.md`; Claude Code accepts every
// key of its frontmatter reference.
describe('projectPluginForHosts: hand-written frontmatter keys per host (§5.3)', () => {
  const MANUAL =
    'disable-model-invocation: true\nallowed-tools: Bash(git *)\nmodel: inherit\nx-owner: ops\n';

  it('Codex gets the invocation policy in agents/openai.yaml; Claude Code keeps the source', () => {
    write(pluginDir, 'skills/deploy/SKILL.md', skillMd('deploy', MANUAL));
    write(pluginDir, 'skills/deploy/agents/openai.yaml', 'interface:\n  display_name: Deploy\n');
    write(pluginDir, 'skills/plain/SKILL.md', skillMd('plain'));
    const { hosts, findings } = projectPluginForHosts({
      pluginDir,
      targets: ['claude', 'codex', 'cursor'],
    });
    expect(findings).toEqual([]);

    const claude = hostFor(hosts, 'claude');
    expect(claude.changes).toEqual([]);
    expect(claude.findings).toEqual([]);
    expect(claude.outcomes.map((o) => o.feature)).toEqual(['skills.audience', 'skills.audience']);

    const codex = hostFor(hosts, 'codex');
    expect(codex.findings).toEqual([]);
    expect(codex.outcomes.map((o) => [o.feature, o.subject, o.host, o.implementation])).toEqual([
      ['skills.audience', 'deploy', 'codex', 'native'],
      ['skills.audience', 'plain', 'codex', 'native'],
      ['skills.frontmatter', 'deploy#disable-model-invocation', 'codex', 'native'],
    ]);
    const out = applyTo(codex);
    expect(tree(out)).toEqual(tree(pluginDir));
    expect(read(out, 'skills/deploy/SKILL.md')).toBe(
      skillMd('deploy', 'allowed-tools: Bash(git *)\nmodel: inherit\nx-owner: ops\n'),
    );
    expect(read(out, 'skills/deploy/agents/openai.yaml')).toBe(
      'interface:\n  display_name: Deploy\npolicy:\n  allow_implicit_invocation: false\n',
    );
    expect(read(out, 'skills/plain/SKILL.md')).toBe(skillMd('plain'));

    // A target the model does not cover: the keys are left as written, and the restriction that
    // Claude Code applies and Cursor does not is a warning there.
    const cursor = hostFor(hosts, 'cursor');
    expect(cursor.changes).toEqual([]);
    expect(cursor.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-audience-conflict'],
    ]);
  });

  it('a user-only audience beside the hand-written key gives Codex one write per file', () => {
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: user\ndisable-model-invocation: true\n'),
    );
    const { hosts } = projectPluginForHosts({ pluginDir, targets: ['claude', 'codex'] });
    const codex = hostFor(hosts, 'codex');
    expect(codex.changes.map((c) => (c.kind === 'move' ? c.to : c.path))).toEqual([
      'skills/deploy/SKILL.md',
      'skills/deploy/agents/openai.yaml',
    ]);
    const out = applyTo(codex);
    expect(read(out, 'skills/deploy/SKILL.md')).toBe(skillMd('deploy'));
    expect(read(out, 'skills/deploy/agents/openai.yaml')).toBe(
      'policy:\n  allow_implicit_invocation: false\n',
    );
    expect(read(applyTo(hostFor(hosts, 'claude')), 'skills/deploy/SKILL.md')).toBe(
      skillMd('deploy', 'disable-model-invocation: true\n'),
    );
  });

  it('leaves the skill out of Codex, without throwing, when the policy cannot be written (§3)', () => {
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'disable-model-invocation: true\n'),
    );
    write(pluginDir, 'skills/deploy/agents/openai.yaml/keep.txt', 'a directory, not a file\n');
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(findings).toEqual([]);
    const codex = hostFor(hosts, 'codex');
    expect(codex.findings.map((f) => [f.severity, f.code])).toEqual([
      ['hard', 'source-unreadable'],
    ]);
    expect(codex.findings[0]?.message).toContain('skill "deploy" on Codex');
    expect(codex.outcomes.map((o) => [o.feature, o.subject, o.implementation, o.fidelity])).toEqual(
      [
        ['skills.audience', 'deploy', 'unavailable', ['omitted']],
        ['skills.frontmatter', 'deploy#disable-model-invocation', 'unavailable', ['omitted']],
      ],
    );
    expect(codex.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
    expect(fs.existsSync(path.join(applyTo(codex), 'skills', 'deploy'))).toBe(false);
  });
});

// Claude Code reads `yes`, `on` and `1` as true. Codex does not read `paths`, `disallowed-tools` or
// `user-invocable` at all, and a hand-written `agents/openai.yaml` is the statement about Codex.
describe('projectPluginForHosts: restrictions written by hand, on Codex alone (§3, §5.3)', () => {
  it('carries a boolean written as yes, and warns about restricting keys Codex does not read', () => {
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'disable-model-invocation: yes\npaths: "infra/**"\n'),
    );
    const { hosts, findings } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    expect(findings).toEqual([]);
    const codex = hostFor(hosts, 'codex');
    expect(codex.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-frontmatter-unenforced'],
    ]);
    expect(codex.findings[0]?.message).toContain('skill "deploy" on Codex');
    expect(codex.findings[0]?.message).toContain('"paths"');
    const out = applyTo(codex);
    expect(read(out, 'skills/deploy/SKILL.md')).toBe(skillMd('deploy', 'paths: "infra/**"\n'));
    expect(read(out, 'skills/deploy/agents/openai.yaml')).toBe(
      'policy:\n  allow_implicit_invocation: false\n',
    );
  });

  it('keeps a hand-written agents/openai.yaml that allows implicit invocation, with a warning', () => {
    write(
      pluginDir,
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'disable-model-invocation: true\n'),
    );
    write(
      pluginDir,
      'skills/deploy/agents/openai.yaml',
      'policy:\n  allow_implicit_invocation: true\n',
    );
    const { hosts } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    const codex = hostFor(hosts, 'codex');
    expect(codex.changes).toEqual([]);
    expect(codex.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-audience-conflict'],
    ]);
  });

  it('warns that an agent-only skill kept under the prefix can only be invoked by the user', () => {
    write(
      pluginDir,
      'skills/triage/SKILL.md',
      skillMd(
        'triage',
        'audience: agent\naudience-fallback: widen\ndisable-model-invocation: true\n',
      ),
    );
    const { hosts } = projectPluginForHosts({ pluginDir, targets: ['codex'] });
    const codex = hostFor(hosts, 'codex');
    expect(codex.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-audience-widened'],
      ['soft', 'skill-audience-conflict'],
    ]);
    expect(read(applyTo(codex), 'skills/agent-only-triage/agents/openai.yaml')).toBe(
      'policy:\n  allow_implicit_invocation: false\n',
    );
  });
});
