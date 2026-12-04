/**
 * Tests for skill projection onto one host: the frontmatter transform and the audience transform
 * composed, with the returned changes applied to a copy of a plugin on disk by a strict applier.
 *
 * Expected values are written from the unified model and the hosts' documentation:
 *
 * - §5.3: each key is emitted, relocated or removed per host; the two source keys are removed
 *   everywhere.
 * - §5.1: a user-only skill is native on Codex through `agents/openai.yaml`; an agent-only skill
 *   is left out of Codex, or kept under the `agent-only-` prefix with `audience-fallback: widen`.
 * - §3: a restriction is never relaxed without the author's choice.
 * - §4.1: reports are scoped to what is in a targeted host's output.
 * - Codex: `policy.allow_implicit_invocation: false` in `agents/openai.yaml` beside the skill.
 * - A claude.ai skill upload accepts only `name`, `description`, `license`, `compatibility`,
 *   `metadata` and `allowed-tools`.
 * - A change list is ordered and applied one change at a time; a file is written once.
 * - A skill that cannot be built for a host without losing a restriction is left out of it, with
 *   an `unavailable [omitted]` outcome carrying the `hard` finding, as for an audience failure.
 * - A restricting key a host keeps but does not read restricts nothing there, which is a warning.
 * - A frontmatter outcome has the feature `skills.frontmatter` and the subject `<skill>#<key>`.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 4.1, 5.1 and 5.3
 * @see https://learn.chatgpt.com/docs/build-skills.md#optional-metadata
 * @see https://code.claude.com/docs/en/skills.md#using-skill-frontmatter-outside-claude-code
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadCapabilityGrid } from '../capability-grid/lookup.js';
import type { Grid, HostId } from '../capability-grid/schema.js';
import { applyHostChanges } from '../test-support/apply-host-changes.js';
import type { AudienceHost } from './model.js';
import { projectSkillsForHost } from './skill-projection.js';
import type { HostSkillsResult } from './skill-projection.js';
import { readSourceSkills } from './source-skills.js';
import { openPlugin } from '../plugin-source.js';

const GRID = loadCapabilityGrid();
const PLUGIN = 'ops';

let workDir: string;
let pluginDir: string;
let outputs = 0;

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-projection-'));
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

function skillMd(name: string, extra = ''): string {
  return `---\nname: ${name}\ndescription: Does ${name}.\n${extra}---\n# ${name}\n`;
}

/** Reads the plugin from disk and projects its skills onto `host`. */
function project(
  host: HostId | AudienceHost,
  { grid = GRID, claudeCodeTargeted = true } = {},
): HostSkillsResult {
  const source = readSourceSkills(openPlugin(pluginDir, PLUGIN));
  expect(source.findings).toEqual([]);
  return projectSkillsForHost(source.skills, {
    grid,
    host: typeof host === 'string' ? { kind: 'grid', id: host } : host,
    plugin: PLUGIN,
    skillsEntries: source.entries,
    restrictingHostTargeted: claudeCodeTargeted,
  });
}

/** Applies the changes strictly to a fresh copy of the plugin and returns a reader of the copy. */
function apply(result: HostSkillsResult) {
  outputs += 1;
  const dest = path.join(workDir, `out-${String(outputs)}`);
  applyHostChanges(pluginDir, dest, result.changes);
  return {
    read: (rel: string): string => fs.readFileSync(path.join(dest, ...rel.split('/')), 'utf-8'),
    exists: (rel: string): boolean => fs.existsSync(path.join(dest, ...rel.split('/'))),
  };
}

function codes(result: HostSkillsResult) {
  return result.findings.map((f) => [f.severity, f.code]);
}

function outcomes(result: HostSkillsResult) {
  return result.outcomes.map((o) => [o.feature, o.subject, o.implementation, o.fidelity]);
}

const POLICY_OFF = 'policy:\n  allow_implicit_invocation: false\n';

describe('Codex: a hand-written disable-model-invocation (§5.3)', () => {
  it('is carried to a generated agents/openai.yaml and leaves SKILL.md', () => {
    write('skills/deploy/SKILL.md', skillMd('deploy', 'disable-model-invocation: true\n'));
    const result = project('codex');
    expect(result.changes).toEqual([
      { kind: 'write', path: 'skills/deploy/SKILL.md', content: skillMd('deploy') },
      { kind: 'write', path: 'skills/deploy/agents/openai.yaml', content: POLICY_OFF },
    ]);
    expect(codes(result)).toEqual([]);
    expect(outcomes(result)).toEqual([
      ['skills.audience', 'deploy', 'native', []],
      ['skills.frontmatter', 'deploy#disable-model-invocation', 'native', []],
    ]);
    const out = apply(result);
    expect(out.read('skills/deploy/SKILL.md')).toBe(skillMd('deploy'));
    expect(out.read('skills/deploy/agents/openai.yaml')).toBe(POLICY_OFF);
  });

  it('agrees with a user-only audience: one edit, one write per file (§5.1)', () => {
    write(
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: user\ndisable-model-invocation: true\n'),
    );
    const result = project('codex');
    expect(result.changes).toEqual([
      { kind: 'write', path: 'skills/deploy/SKILL.md', content: skillMd('deploy') },
      { kind: 'write', path: 'skills/deploy/agents/openai.yaml', content: POLICY_OFF },
    ]);
    expect(codes(result)).toEqual([]);
    apply(result);
  });

  it('keeps what an existing agents/openai.yaml states, with its line endings and a BOM in SKILL.md', () => {
    write(
      'skills/deploy/SKILL.md',
      '﻿---\r\nname: deploy\r\n# manual only\r\ndisable-model-invocation: true\r\ndescription: Deploys.\r\naudience: user\r\n---\r\nBody.\r\n',
    );
    write('skills/deploy/agents/openai.yaml', 'interface:\r\n  display_name: Deploy\r\n');
    const out = apply(project('codex'));
    expect(out.read('skills/deploy/SKILL.md')).toBe(
      '﻿---\r\nname: deploy\r\n# manual only\r\ndescription: Deploys.\r\n---\r\nBody.\r\n',
    );
    expect(out.read('skills/deploy/agents/openai.yaml')).toBe(
      'interface:\r\n  display_name: Deploy\r\npolicy:\r\n  allow_implicit_invocation: false\r\n',
    );
  });

  it('writes nothing to a policy file that already turns implicit invocation off', () => {
    write('skills/deploy/SKILL.md', skillMd('deploy', 'disable-model-invocation: true\n'));
    write('skills/deploy/agents/openai.yaml', POLICY_OFF);
    expect(project('codex').changes).toEqual([
      { kind: 'write', path: 'skills/deploy/SKILL.md', content: skillMd('deploy') },
    ]);
  });

  it('false with a user-only audience: the audience still turns implicit invocation off', () => {
    write(
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: user\ndisable-model-invocation: false\n'),
    );
    const out = apply(project('codex'));
    // Codex does not read the key, so a false is left where it is.
    expect(out.read('skills/deploy/SKILL.md')).toBe(
      skillMd('deploy', 'disable-model-invocation: false\n'),
    );
    expect(out.read('skills/deploy/agents/openai.yaml')).toBe(POLICY_OFF);
  });

  it('false alone: nothing is written, so the file keeps its exact layout', () => {
    write(
      'skills/deploy/SKILL.md',
      '---\nname: deploy\ndescription: >-\n  Deploys\n  things.\nallowed-tools: [Read,  Grep]\ndisable-model-invocation: false # default\n---\nBody.\n',
    );
    const result = project('codex');
    expect(result.changes).toEqual([]);
    expect(result.findings).toEqual([]);
    expect(outcomes(result)).toEqual([['skills.audience', 'deploy', 'native', []]]);
  });

  it.each(['yes', 'ON', '1', '"true"'])(
    'carries %s, which Claude Code reads as true, to the policy file',
    (value) => {
      write('skills/deploy/SKILL.md', skillMd('deploy', `disable-model-invocation: ${value}\n`));
      const out = apply(project('codex'));
      expect(out.read('skills/deploy/SKILL.md')).toBe(skillMd('deploy'));
      expect(out.read('skills/deploy/agents/openai.yaml')).toBe(POLICY_OFF);
    },
  );

  describe('beside an agents/openai.yaml that states policy.allow_implicit_invocation: true', () => {
    const ALLOWS = 'policy:\n  allow_implicit_invocation: true\n';

    it('keeps the file, which is the statement about Codex, and warns, naming both', () => {
      write('skills/deploy/SKILL.md', skillMd('deploy', 'disable-model-invocation: true\n'));
      write('skills/deploy/agents/openai.yaml', ALLOWS);
      const result = project('codex');
      expect(result.changes).toEqual([]);
      expect(codes(result)).toEqual([['soft', 'skill-audience-conflict']]);
      expect(result.findings[0]?.message).toContain('"disable-model-invocation"');
      expect(result.findings[0]?.message).toContain('policy.allow_implicit_invocation: true');
      expect(outcomes(result)).toEqual([['skills.audience', 'deploy', 'native', []]]);
    });

    it('is overridden by a declared user-only audience, with one write per file', () => {
      write(
        'skills/deploy/SKILL.md',
        skillMd('deploy', 'audience: user\ndisable-model-invocation: true\n'),
      );
      write('skills/deploy/agents/openai.yaml', ALLOWS);
      const result = project('codex');
      expect(codes(result)).toEqual([]);
      const out = apply(result);
      expect(out.read('skills/deploy/SKILL.md')).toBe(skillMd('deploy'));
      expect(out.read('skills/deploy/agents/openai.yaml')).toBe(POLICY_OFF);
    });
  });

  it('moves with a skill kept under the agent-only- prefix: writes name the moved directory', () => {
    write(
      'skills/triage/SKILL.md',
      skillMd(
        'triage',
        'audience: agent\naudience-fallback: widen\ndisable-model-invocation: true\n',
      ),
    );
    write('skills/triage/scripts/run.sh', '#!/bin/sh\n');
    // Codex is the only target here: the warning does not depend on Claude Code being built.
    const result = project('codex', { claudeCodeTargeted: false });
    expect(result.changes.map((c) => [c.kind, c.kind === 'move' ? c.to : c.path])).toEqual([
      ['move', 'skills/agent-only-triage'],
      ['write', 'skills/agent-only-triage/SKILL.md'],
      ['write', 'skills/agent-only-triage/agents/openai.yaml'],
    ]);
    // The policy keeps the agent from picking the skill up, against the declared audience.
    expect(codes(result)).toEqual([
      ['soft', 'skill-audience-widened'],
      ['soft', 'skill-audience-conflict'],
    ]);
    expect(result.findings[1]?.message).toContain('skill "triage" on Codex');
    expect(result.findings[1]?.message).toContain('declared audience is agent');
    // The skill's directory is renamed in the output, so no source path is named.
    expect(result.findings[1]?.message).not.toContain('skills/triage/');
    const out = apply(result);
    expect(out.exists('skills/triage')).toBe(false);
    expect(out.read('skills/agent-only-triage/SKILL.md')).toBe(
      '---\nname: agent-only-triage\ndescription: Does triage.\n---\n# triage\n',
    );
    expect(out.read('skills/agent-only-triage/agents/openai.yaml')).toBe(POLICY_OFF);
    expect(out.exists('skills/agent-only-triage/scripts/run.sh')).toBe(true);
  });

  it('reports nothing about the keys of a skill that is left out of the host (§4.1)', () => {
    write(
      'skills/triage/SKILL.md',
      skillMd('triage', 'audience: agent\ndisable-model-invocation: yes please\n'),
    );
    const result = project('codex');
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/triage' }]);
    expect(codes(result)).toEqual([['soft', 'skill-audience-omitted']]);
    expect(outcomes(result)).toEqual([['skills.audience', 'triage', 'unavailable', ['omitted']]]);
    expect(apply(result).exists('skills/triage')).toBe(false);
  });

  it('leaves the skill out and fails the host when agents/openai.yaml is a link out of the plugin', () => {
    write('skills/deploy/SKILL.md', skillMd('deploy', 'disable-model-invocation: true\n'));
    write('skills/plain/SKILL.md', skillMd('plain'));
    const outside = path.join(workDir, 'outside.yaml');
    fs.writeFileSync(outside, 'interface: {}\n');
    fs.mkdirSync(path.join(pluginDir, 'skills', 'deploy', 'agents'));
    fs.symlinkSync(outside, path.join(pluginDir, 'skills', 'deploy', 'agents', 'openai.yaml'));
    const result = project('codex');
    // One finding, reported once, attached to both outcomes of the skill.
    expect(codes(result)).toEqual([['hard', 'source-unreadable']]);
    expect(outcomes(result)).toEqual([
      ['skills.audience', 'deploy', 'unavailable', ['omitted']],
      ['skills.audience', 'plain', 'native', []],
      ['skills.frontmatter', 'deploy#disable-model-invocation', 'unavailable', ['omitted']],
    ]);
    for (const outcome of result.outcomes.filter((o) => o.implementation === 'unavailable')) {
      expect(outcome.findings).toEqual(result.findings);
    }
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
    const out = apply(result);
    expect(out.exists('skills/deploy')).toBe(false);
    expect(out.exists('skills/plain/SKILL.md')).toBe(true);
    expect(fs.readFileSync(outside, 'utf-8')).toBe('interface: {}\n');
  });

  it('gives a user-only audience and a hand-written key the same shape for the same failure', () => {
    for (const extra of ['audience: user\n', 'disable-model-invocation: true\n']) {
      write('skills/deploy/SKILL.md', skillMd('deploy', extra));
      write('skills/deploy/agents/openai.yaml', 'policy: [unclosed\n');
      const result = project('codex');
      expect(codes(result)).toEqual([['hard', 'schema-invalid']]);
      expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
      expect(outcomes(result)[0]).toEqual([
        'skills.audience',
        'deploy',
        'unavailable',
        ['omitted'],
      ]);
    }
  });
});

describe('Codex: restricting keys it keeps but does not read (§3)', () => {
  it('warns per skill and key, whether or not Claude Code is targeted, and changes nothing', () => {
    write('skills/scoped/SKILL.md', skillMd('scoped', 'paths: "src/**"\ndisallowed-tools: Bash\n'));
    write('skills/hidden/SKILL.md', skillMd('hidden', 'user-invocable: false\n'));
    write('skills/deploy/SKILL.md', skillMd('deploy', 'disable-model-invocation: true\n'));
    for (const claudeCodeTargeted of [true, false]) {
      const result = project('codex', { claudeCodeTargeted });
      // `disable-model-invocation` is carried to Codex's own form, so it is not among them.
      expect(codes(result)).toEqual([
        ['soft', 'skill-frontmatter-unenforced'],
        ['soft', 'skill-frontmatter-unenforced'],
        ['soft', 'skill-frontmatter-unenforced'],
      ]);
      expect(result.findings.map((f) => f.message.slice(0, f.message.indexOf(':')))).toEqual([
        'skill "hidden" on Codex',
        'skill "scoped" on Codex',
        'skill "scoped" on Codex',
      ]);
      expect(result.findings[0]?.message).toContain('"user-invocable"');
      expect(result.findings[1]?.message).toContain('"paths"');
      expect(result.findings[2]?.message).toContain('"disallowed-tools"');
      expect(result.changes.map((c) => (c.kind === 'move' ? c.to : c.path))).toEqual([
        'skills/deploy/SKILL.md',
        'skills/deploy/agents/openai.yaml',
      ]);
    }
  });

  it('does not warn about a skill that is left out of Codex', () => {
    write('skills/triage/SKILL.md', skillMd('triage', 'audience: agent\npaths: "src/**"\n'));
    expect(codes(project('codex'))).toEqual([['soft', 'skill-audience-omitted']]);
  });
});

describe('Claude Code: every key stays (§5.3)', () => {
  it('changes nothing for hand-written keys, and removes only the source keys', () => {
    write(
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'disable-model-invocation: true\nallowed-tools: Bash\nmodel: inherit\n'),
    );
    write('skills/plain/SKILL.md', skillMd('plain', 'audience: both\npaths: "src/**"\n'));
    const result = project('claude-code');
    expect(result.changes).toEqual([
      {
        kind: 'write',
        path: 'skills/plain/SKILL.md',
        content: skillMd('plain', 'paths: "src/**"\n'),
      },
    ]);
    expect(codes(result)).toEqual([]);
    expect(outcomes(result)).toEqual([
      ['skills.audience', 'deploy', 'native', []],
      ['skills.audience', 'plain', 'native', []],
    ]);
  });
});

describe('a host that accepts only the floor (Claude.ai, §5.3)', () => {
  it('removes the other keys and the source keys in one write', () => {
    write(
      'skills/plain/SKILL.md',
      skillMd('plain', 'audience: both\nmodel: inherit\nlicense: MIT\nargument-hint: "[env]"\n'),
    );
    const result = project('claude-ai-chat');
    expect(result.changes).toEqual([
      { kind: 'write', path: 'skills/plain/SKILL.md', content: skillMd('plain', 'license: MIT\n') },
    ]);
    expect(codes(result)).toEqual([
      ['soft', 'skill-frontmatter-removed'],
      ['soft', 'skill-frontmatter-removed'],
    ]);
    expect(outcomes(result)).toEqual([
      ['skills.audience', 'plain', 'native', []],
      ['skills.frontmatter', 'plain#model', 'unavailable', ['omitted']],
      ['skills.frontmatter', 'plain#argument-hint', 'unavailable', ['omitted']],
    ]);
    expect(apply(result).read('skills/plain/SKILL.md')).toBe(skillMd('plain', 'license: MIT\n'));
  });

  it('leaves out a skill whose hand-written restriction it cannot carry, and fails the host (§3)', () => {
    write(
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'disable-model-invocation: yes\nmodel: inherit\n'),
    );
    write('skills/plain/SKILL.md', skillMd('plain'));
    const result = project('claude-ai-cowork', { claudeCodeTargeted: false });
    // Only what caused the skill to be left out is reported about its keys.
    expect(codes(result)).toEqual([['hard', 'skill-frontmatter-removed']]);
    expect(result.findings[0]?.message).toContain('skill "deploy" on Claude.ai Cowork');
    expect(result.findings[0]?.message).toContain('"disable-model-invocation"');
    expect(outcomes(result)).toEqual([
      ['skills.audience', 'deploy', 'unavailable', ['omitted']],
      ['skills.audience', 'plain', 'native', []],
      ['skills.frontmatter', 'deploy#disable-model-invocation', 'unavailable', ['omitted']],
    ]);
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
    expect(apply(result).exists('skills/deploy')).toBe(false);
  });
});

describe('the audience transform reads the keys as the frontmatter transform left them', () => {
  it('does not report a conflict that a removed key resolved, through an alias, before removal', () => {
    // A grid on which Claude Code does not accept `x-override`, so the key is removed there.
    const grid = structuredClone(GRID);
    grid.hosts['claude-code'].skills.frontmatter.keys['x-override'] = {
      handling: 'remove',
      evidence: [{ kind: 'documentation', ref: 'https://example.com', date: '2026-01-15' }],
    };
    // `*invoke` refers to the last `&invoke` before it: `true` as written, `false` once
    // `x-override` is removed. Claude Code then reads disable-model-invocation: false, which
    // agrees with the agent-only audience.
    write(
      'skills/deploy/SKILL.md',
      skillMd(
        'deploy',
        'audience: agent\nx-fallback: &invoke false\nx-override: &invoke true\ndisable-model-invocation: *invoke\n',
      ),
    );
    const result = project('claude-code', { grid });
    expect(codes(result)).toEqual([['soft', 'skill-frontmatter-removed']]);
    expect(apply(result).read('skills/deploy/SKILL.md')).toContain(
      'disable-model-invocation: *invoke',
    );
  });
});

describe('a key the grid records nothing about is kept, with one warning per key and host', () => {
  /** The shipped grid without Codex's rule for unlisted keys. */
  function gridWithoutCodexRule(): Grid {
    const grid = structuredClone(GRID);
    delete grid.hosts.codex.skills.frontmatter.unlisted;
    return grid;
  }

  it('warns once per key, naming the key, the host and the skills that state it', () => {
    write('skills/a/SKILL.md', skillMd('a', 'model: inherit\neffort: high\n'));
    write('skills/b/SKILL.md', skillMd('b', 'model: inherit\n'));
    const result = project('codex', { grid: gridWithoutCodexRule() });
    expect(result.changes).toEqual([]);
    expect(codes(result)).toEqual([
      ['soft', 'skill-frontmatter-unrecorded'],
      ['soft', 'skill-frontmatter-unrecorded'],
    ]);
    const [model, effort] = result.findings;
    expect(model?.plugin).toBe('ops');
    expect(model?.message).toContain('"model" on Codex');
    expect(model?.message).toContain('"a", "b"');
    expect(effort?.message).toContain('"effort" on Codex');
    expect(effort?.message).not.toContain('"b"');
  });

  it('does not warn about the keys of a skill the host leaves out', () => {
    write('skills/a/SKILL.md', skillMd('a', 'audience: agent\nmodel: inherit\n'));
    const result = project('codex', { grid: gridWithoutCodexRule() });
    expect(codes(result)).toEqual([['soft', 'skill-audience-omitted']]);
  });

  it('does not warn on a host whose rule is recorded', () => {
    write('skills/a/SKILL.md', skillMd('a', 'model: inherit\n'));
    expect(project('codex').findings).toEqual([]);
    expect(project('claude-code').findings).toEqual([]);
  });
});

describe('a host the unified model does not cover yet (§4.2)', () => {
  it('leaves every key as written and removes only the source keys', () => {
    write(
      'skills/deploy/SKILL.md',
      skillMd('deploy', 'audience: both\ndisable-model-invocation: true\nmodel: inherit\n'),
    );
    const result = project({ kind: 'uncovered', label: 'Cursor' }, { claudeCodeTargeted: false });
    expect(result.changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content: skillMd('deploy', 'disable-model-invocation: true\nmodel: inherit\n'),
      },
    ]);
    expect(result.outcomes).toEqual([]);
    expect(result.findings).toEqual([]);
  });
});

describe('the change list stays applicable when both transforms edit several skills', () => {
  it('orders removals, then moves, then writes, and writes each file once', () => {
    write(
      'skills/gone/SKILL.md',
      skillMd('gone', 'audience: agent\ndisable-model-invocation: true\n'),
    );
    write(
      'skills/a/SKILL.md',
      skillMd('a', 'audience: agent\naudience-fallback: widen\ndisable-model-invocation: true\n'),
    );
    write(
      'skills/agent-only-a/SKILL.md',
      skillMd(
        'agent-only-a',
        'audience: agent\naudience-fallback: widen\ndisable-model-invocation: true\n',
      ),
    );
    write(
      'skills/manual/SKILL.md',
      skillMd('manual', 'audience: user\ndisable-model-invocation: true\n'),
    );
    const result = project('codex');
    expect(result.changes.map((c) => [c.kind, c.kind === 'move' ? c.to : c.path])).toEqual([
      ['remove', 'skills/gone'],
      ['move', 'skills/agent-only-agent-only-a'],
      ['move', 'skills/agent-only-a'],
      ['write', 'skills/agent-only-a/SKILL.md'],
      ['write', 'skills/agent-only-a/agents/openai.yaml'],
      ['write', 'skills/agent-only-agent-only-a/SKILL.md'],
      ['write', 'skills/agent-only-agent-only-a/agents/openai.yaml'],
      ['write', 'skills/manual/SKILL.md'],
      ['write', 'skills/manual/agents/openai.yaml'],
    ]);
    const out = apply(result);
    expect(out.read('skills/agent-only-a/SKILL.md')).toBe(
      '---\nname: agent-only-a\ndescription: Does a.\n---\n# a\n',
    );
    expect(out.read('skills/agent-only-a/agents/openai.yaml')).toBe(POLICY_OFF);
    expect(out.read('skills/agent-only-agent-only-a/SKILL.md')).toBe(
      '---\nname: agent-only-agent-only-a\ndescription: Does agent-only-a.\n---\n# agent-only-a\n',
    );
    expect(out.read('skills/agent-only-agent-only-a/agents/openai.yaml')).toBe(POLICY_OFF);
    expect(out.read('skills/manual/agents/openai.yaml')).toBe(POLICY_OFF);
  });
});
