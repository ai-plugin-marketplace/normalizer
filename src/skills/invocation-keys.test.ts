/**
 * Tests for the `skill-audience-conflict` findings: a hand-written Claude Code invocation key
 * (`disable-model-invocation`, `user-invocable`) that disagrees with the skill's declared audience,
 * or with a hand-written `agents/openai.yaml`, on one host.
 *
 * Each case drives the frontmatter and audience transforms composed, as a build runs them, and pins
 * the whole finding: severity, code, plugin, message and hint, and where it falls among the other
 * findings about the host. Expected values follow from the unified model and the hosts' docs:
 *
 * - Claude Code reads `disable-model-invocation: true` as "only the user invokes the skill" and
 *   `user-invocable: false` as "only the agent does"; both set leaves nobody able to invoke it.
 * - Codex reads neither key. A user-only skill is written there as
 *   `policy.allow_implicit_invocation: false` in `agents/openai.yaml` beside the skill.
 * - §3: a restriction an author wrote is not dropped without a warning.
 * - §4.1: findings are scoped to targeted hosts.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 4.1, 5.1 and 5.3
 * @see https://code.claude.com/docs/en/skills.md#control-who-invokes-a-skill
 * @see https://learn.chatgpt.com/docs/build-skills.md#optional-metadata
 */

import { describe, expect, it } from 'vitest';

import { loadCapabilityGrid } from '../capability-grid/lookup.js';
import type { HostId } from '../capability-grid/schema.js';
import type { Finding } from '../findings.js';
import { parseSkillAudienceDeclaration } from './audience.js';
import type { AudienceHost, CodexPolicyFileSource, SourceSkill } from './model.js';
import { frontmatterValues, parseSkillFile } from './skill-file.js';
import { projectSkillsForHost } from './skill-projection.js';

const GRID = loadCapabilityGrid();
const PLUGIN = 'ops';
const CURSOR: AudienceHost = { kind: 'uncovered', label: 'Cursor' };

/** A skill named `deploy` with the given extra frontmatter lines, as the reader builds it. */
function skill(extra: string, codexPolicyFile: CodexPolicyFileSource = { kind: 'absent' }) {
  const parsed = parseSkillFile(`---\nname: deploy\ndescription: Deploys.\n${extra}---\nBody.\n`);
  if (!parsed.ok) throw new Error(parsed.problem);
  const source: SourceSkill = {
    dir: 'skills/deploy',
    name: 'deploy',
    file: parsed.file,
    declaration: parseSkillAudienceDeclaration(frontmatterValues(parsed.file), { skill: 'deploy' })
      .declaration,
    codexPolicyFile,
  };
  return source;
}

/** Every finding the build reports about the skill on `host`. */
function findings(
  host: HostId | AudienceHost,
  source: SourceSkill,
  claudeCodeTargeted = true,
): readonly Finding[] {
  return projectSkillsForHost([source], {
    grid: GRID,
    host: typeof host === 'string' ? { kind: 'grid', id: host } : host,
    plugin: PLUGIN,
    skillsEntries: ['deploy'],
    restrictingHostTargeted: claudeCodeTargeted,
  }).findings;
}

function conflict(message: string, hint: string): Finding {
  return { severity: 'soft', code: 'skill-audience-conflict', plugin: PLUGIN, message, hint };
}

const conflictsOf = (list: readonly Finding[]) =>
  list.filter((f) => f.code === 'skill-audience-conflict');

describe('on Claude Code: a key that restricts the skill to the other audience', () => {
  it.each([
    ['user', 'user-invocable: false', 'agent'],
    ['user', 'user-invocable: no', 'agent'],
    ['agent', 'disable-model-invocation: true', 'user'],
    ['agent', 'disable-model-invocation: On', 'user'],
  ] as const)('audience %s with %s leaves nobody able to invoke it', (audience, line, to) => {
    const stated = line.startsWith('user')
      ? 'user-invocable: false'
      : 'disable-model-invocation: true';
    expect(conflictsOf(findings('claude-code', skill(`audience: ${audience}\n${line}\n`)))).toEqual(
      [
        conflict(
          `skill "deploy" on Claude Code: ${stated} restricts the skill to the ${to}, but its declared audience is ${audience}; neither the user nor the agent can then invoke it there`,
          `remove ${stated}, or change audience to match it`,
        ),
      ],
    );
  });

  it.each([
    'audience: user\ndisable-model-invocation: true\n',
    'audience: agent\nuser-invocable: false\n',
    'audience: both\ndisable-model-invocation: true\n',
    'disable-model-invocation: true\n',
    'audience: agent\ndisable-model-invocation: false\n',
  ])('%j: no conflict', (extra) => {
    expect(conflictsOf(findings('claude-code', skill(extra)))).toEqual([]);
  });
});

describe('on a target outside the model, beside Claude Code: a key on a skill for both', () => {
  it.each([
    ['disable-model-invocation: yes', 'disable-model-invocation: true', 'user'],
    ['audience: both\ndisable-model-invocation: 1', 'disable-model-invocation: true', 'user'],
    ['user-invocable: OFF', 'user-invocable: false', 'agent'],
  ] as const)('%j restricts on Claude Code only', (extra, stated, to) => {
    expect(findings(CURSOR, skill(`${extra}\n`))).toEqual([
      conflict(
        `skill "deploy" on Cursor: ${stated} restricts the skill to the ${to} on Claude Code, but not on Cursor, where it is emitted for both the user and the agent`,
        `replace ${stated} with audience: ${to} to restrict the skill on every host that can`,
      ),
    ]);
  });

  it('reports nothing when Claude Code is not targeted', () => {
    expect(findings(CURSOR, skill('disable-model-invocation: true\n'), false)).toEqual([]);
  });

  it('reports nothing about a restricted skill, which is left out there instead', () => {
    expect(conflictsOf(findings(CURSOR, skill('audience: user\nuser-invocable: false\n')))).toEqual(
      [],
    );
  });
});

describe('on Codex, which does not read the keys', () => {
  it('user-invocable: false beside audience: user: the declared audience applies', () => {
    expect(
      conflictsOf(findings('codex', skill('audience: user\nuser-invocable: false\n'))),
    ).toEqual([
      conflict(
        'skill "deploy" on Codex: the frontmatter key "user-invocable" keeps the user from invoking the skill, but its declared audience is user; Codex does not read the key, so the declared audience is what applies there and the user is not kept out by it',
        'remove "user-invocable", or change audience to match it',
      ),
    ]);
  });

  it('keeps the conflict in key order among the other key findings', () => {
    const list = findings(
      'codex',
      skill('audience: user\nuser-invocable: false\npaths: "src/**"\n'),
    );
    expect(list.map((f) => f.code)).toEqual([
      'skill-audience-conflict',
      'skill-frontmatter-unenforced',
    ]);
  });

  it('a hand-written policy file that allows implicit invocation wins over the key', () => {
    const source = skill('disable-model-invocation: true\n', {
      kind: 'file',
      content: 'policy:\n  allow_implicit_invocation: true\n',
    });
    expect(findings('codex', source)).toEqual([
      conflict(
        'skill "deploy" on Codex: the frontmatter key "disable-model-invocation" keeps the agent from invoking the skill, but skills/deploy/agents/openai.yaml states policy.allow_implicit_invocation: true; the file is the statement about Codex and is kept as written, so the agent can invoke the skill there',
        'remove policy.allow_implicit_invocation from skills/deploy/agents/openai.yaml to have "disable-model-invocation" apply on Codex, or declare audience: user',
      ),
    ]);
  });

  it('a key carried to the policy file on an agent-only skill keeps the agent out', () => {
    const list = findings(
      'codex',
      skill('audience: agent\naudience-fallback: widen\ndisable-model-invocation: true\n'),
    );
    expect(list.map((f) => f.code)).toEqual(['skill-audience-widened', 'skill-audience-conflict']);
    expect(list[1]).toEqual(
      conflict(
        'skill "deploy" on Codex: the frontmatter key "disable-model-invocation" is carried to agents/openai.yaml beside the skill as policy.allow_implicit_invocation: false, which keeps the agent from invoking the skill, but its declared audience is agent; only the user can then invoke it there',
        'remove "disable-model-invocation", or change audience to match it',
      ),
    );
  });

  it.each([
    'audience: agent\naudience-fallback: widen\nuser-invocable: false\n',
    'audience: user\ndisable-model-invocation: true\n',
    'audience: user\nuser-invocable: true\n',
    'disable-model-invocation: true\n',
  ])('%j: no conflict', (extra) => {
    expect(conflictsOf(findings('codex', skill(extra)))).toEqual([]);
  });

  it('reports nothing about the keys of a skill whose prefixed name is invalid', () => {
    const list = projectSkillsForHost(
      [skill('audience: agent\naudience-fallback: widen\ndisable-model-invocation: true\n')],
      {
        grid: GRID,
        host: { kind: 'grid', id: 'codex' },
        plugin: PLUGIN,
        skillsEntries: ['deploy', 'agent-only-deploy'],
        restrictingHostTargeted: true,
      },
    ).findings;
    expect(conflictsOf(list)).toEqual([]);
  });
});
