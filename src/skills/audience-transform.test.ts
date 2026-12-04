/**
 * Tests for the audience transform: what is built for each declared audience on each host.
 *
 * Expected values are written from the unified model, not from the transform's output:
 *
 * - §5.1 table: user only is native on Claude Code and on Codex (through a generated
 *   `agents/openai.yaml` beside the skill), and not supported on Claude.ai; agent only is native on
 *   Claude Code and not supported elsewhere; both is native everywhere.
 * - §5.1: where a host cannot honour the audience, the default is to omit the skill and warn, naming
 *   the skill and the host. `audience-fallback: widen` keeps an agent-only skill under the
 *   `agent-only-` prefix, reported with `widened`; the prefixed name is used for the directory too,
 *   and must be a valid name of at most 64 characters that does not conflict with another skill.
 * - §4: `unavailable` is always reported with `[omitted]`.
 * - §5.3: `audience` and `audience-fallback` are removed from every host's output.
 * - §4: the prefix is reported as `projection` with `widened`; the author's declaration is the
 *   opt-in, so it needs no evaluation.
 * - §5.1: `widen` replaces omission only; where the conditional-read projection is enabled, it is
 *   used, and this package fails the build there until it can build the projection.
 * - §7: a failing evaluation turns a native mapping's default off, with a warning.
 *
 * The native controls are the ones each host documents: `disable-model-invocation: true` and
 * `user-invocable: false` on Claude Code, and `policy.allow_implicit_invocation: false` in
 * `agents/openai.yaml` on Codex.
 *
 * @see ../../docs/specs/unified-model.md sections 4, 5.1, 5.3 and 9
 * @see https://code.claude.com/docs/en/skills.md#control-who-invokes-a-skill
 * @see https://learn.chatgpt.com/docs/build-skills.md#optional-metadata
 * @see https://agentskills.io/specification — skill name grammar and length
 */

import { describe, expect, it } from 'vitest';

import { frontmatterHandling, loadCapabilityGrid } from '../capability-grid/lookup.js';
import type { Grid, HostId } from '../capability-grid/schema.js';
import {
  applyPrefixedNameChecks,
  decideAudience,
  projectAudience,
  resolveAgentOnlyFallback,
} from './audience-transform.js';
import { parseSkillAudienceDeclaration } from './audience.js';
import { createDraft } from './model.js';
import type { AudienceHost, SourceSkill } from './model.js';
import { frontmatterValues, parseSkillFile } from './skill-file.js';
import { renderDrafts } from './skill-renames.js';

const yaml = String.raw;

const GRID = loadCapabilityGrid();
const PLUGIN = 'ops';

/** Builds a source skill from its directory name and `SKILL.md` text, as the reader does. */
function skill(dirName: string, content: string, codexPolicyFile?: string): SourceSkill {
  const parsed = parseSkillFile(content);
  if (!parsed.ok) throw new Error(parsed.problem);
  const values = frontmatterValues(parsed.file);
  const name = typeof values['name'] === 'string' ? values['name'] : dirName;
  return {
    dir: `skills/${dirName}`,
    name,
    file: parsed.file,
    declaration: parseSkillAudienceDeclaration(values, { skill: name }).declaration,
    codexPolicyFile:
      codexPolicyFile === undefined
        ? { kind: 'absent' }
        : { kind: 'file', content: codexPolicyFile },
  };
}

/** Cursor, a host the model does not cover yet, whose output is built from the plugin. */
const CURSOR: AudienceHost = { kind: 'uncovered', label: 'Cursor' };

/** Vercel Skills, a host the model does not cover yet that installs from the authored source. */
const VERCEL: AudienceHost = {
  kind: 'source-installed',
  label: 'Vercel Skills',
  gap: "Vercel Skills installs skills by scanning the plugin's authored source.",
};

/**
 * Projects every skill's audience onto a grid host, onto the given host outside the grid, or onto
 * Cursor when `host` is `undefined`, checks the prefixed names and renders the drafts: the audience
 * transform alone, as a host's projection runs it. The entries under `skills/` are the given
 * skills' directories plus `otherEntries`.
 */
function projectAudienceForSkills(
  grid: Grid,
  host: HostId | AudienceHost | undefined,
  skills: readonly SourceSkill[],
  plugin: string,
  otherEntries: readonly string[] = [],
  claudeCodeTargeted = true,
) {
  const context = {
    grid,
    host:
      host === undefined
        ? CURSOR
        : typeof host === 'string'
          ? ({ kind: 'grid', id: host } as const)
          : host,
    plugin,
    skillsEntries: [...skills.map((item) => item.dir.slice('skills/'.length)), ...otherEntries],
    restrictingHostTargeted: claudeCodeTargeted,
  };
  const drafts = skills.map(createDraft);
  for (const draft of drafts) projectAudience(draft, context);
  applyPrefixedNameChecks(drafts, context);
  const outcomes = drafts.flatMap((draft) =>
    draft.audience.outcome === undefined ? [] : [draft.audience.outcome],
  );
  return {
    changes: renderDrafts(drafts),
    outcomes,
    findings: [
      ...drafts.flatMap((draft) => draft.audience.findings),
      ...drafts.flatMap((draft) => draft.audience.conflicts),
    ],
    /** The directories of the skills that are not part of the host's output. */
    leftOut: drafts.filter((draft) => draft.status !== 'emitted').map((draft) => draft.source.dir),
  };
}

/** The frontmatter keys of an emitted `SKILL.md`. */
function emittedKeys(content: string): string[] {
  const parsed = parseSkillFile(content);
  if (!parsed.ok) throw new Error(parsed.problem);
  return Object.keys(frontmatterValues(parsed.file));
}

/** A minimal skill named `name` with the given extra frontmatter lines. */
function named(name: string, extra = ''): SourceSkill {
  return skill(name, `---\nname: ${name}\ndescription: Does a thing.\n${extra}---\nBody.\n`);
}

/** A copy of the shipped grid in which the conditional-read projection on `host` has passed evaluation. */
function gridWithConditionalReadVerified(host: HostId): Grid {
  const grid = structuredClone(GRID);
  grid.hosts[host].skills.conditionalRead.evidence.push({
    kind: 'evaluation',
    ref: 'evals/manifests/4.json',
    hostVersion: '1.0.0',
    model: 'test-model',
    n: 10,
    result: 'pass',
    date: '2026-01-15',
  });
  return grid;
}

describe('decideAudience: the §5.1 table, read from the grid', () => {
  it.each(['claude-code', 'codex', 'claude-ai-chat', 'claude-ai-cowork'] as const)(
    'both is native on %s and needs nothing written',
    (host) => {
      expect(decideAudience(GRID, host, { audience: 'both' })).toMatchObject({
        kind: 'native',
        control: undefined,
        fidelity: [],
      });
    },
  );

  it('user only on Claude Code is the frontmatter key disable-model-invocation: true', () => {
    expect(decideAudience(GRID, 'claude-code', { audience: 'user' })).toMatchObject({
      kind: 'native',
      control: { kind: 'frontmatter', key: 'disable-model-invocation', value: true },
      fidelity: [],
    });
  });

  it('agent only on Claude Code is the frontmatter key user-invocable: false', () => {
    for (const fallback of ['omit', 'widen'] as const) {
      expect(decideAudience(GRID, 'claude-code', { audience: 'agent', fallback })).toMatchObject({
        kind: 'native',
        control: { kind: 'frontmatter', key: 'user-invocable', value: false },
        fidelity: [],
      });
    }
  });

  it('user only on Codex is the policy file, at full fidelity for a plugin skill', () => {
    expect(decideAudience(GRID, 'codex', { audience: 'user' })).toMatchObject({
      kind: 'native',
      control: { kind: 'codex-policy-file' },
      fidelity: [],
    });
  });

  it('agent only on Codex is omitted by default and prefixed with widen', () => {
    expect(decideAudience(GRID, 'codex', { audience: 'agent', fallback: 'omit' }).kind).toBe(
      'omit',
    );
    expect(decideAudience(GRID, 'codex', { audience: 'agent', fallback: 'widen' }).kind).toBe(
      'prefix',
    );
  });

  it.each(['claude-ai-chat', 'claude-ai-cowork'] as const)(
    'neither restricted audience is supported on %s',
    (host) => {
      expect(decideAudience(GRID, host, { audience: 'user' }).kind).toBe('omit');
      expect(decideAudience(GRID, host, { audience: 'agent', fallback: 'omit' }).kind).toBe('omit');
      expect(decideAudience(GRID, host, { audience: 'agent', fallback: 'widen' }).kind).toBe(
        'prefix',
      );
    },
  );

  it('follows the grid, not a host name: a host that loses its native control omits', () => {
    const grid = structuredClone(GRID);
    const claude = grid.hosts['claude-code'].skills.audience;
    claude.userOnly = { ...claude.userOnly, implementation: 'unavailable', fidelity: ['omitted'] };
    expect(decideAudience(grid, 'claude-code', { audience: 'user' }).kind).toBe('omit');
  });

  it('refuses a native grid answer it has no control for, rather than emit nothing', () => {
    const grid = structuredClone(GRID);
    const codex = grid.hosts.codex.skills.audience;
    codex.agentOnly = { ...codex.agentOnly, implementation: 'native', fidelity: [] };
    expect(() => decideAudience(grid, 'codex', { audience: 'agent', fallback: 'omit' })).toThrow(
      /does not know how to write it/,
    );
  });
});

// §5.1: `widen` replaces omission only; where the projection is enabled, the projection is used.
describe('resolveAgentOnlyFallback: the conditional-read projection (§5.1)', () => {
  it('omits by default and prefixes with widen while the projection is not enabled', () => {
    expect(resolveAgentOnlyFallback('omit', false)).toBe('omit');
    expect(resolveAgentOnlyFallback('widen', false)).toBe('prefix');
  });

  it('uses an enabled projection whatever the fallback', () => {
    expect(resolveAgentOnlyFallback('omit', true)).toBe('conditional-read');
    expect(resolveAgentOnlyFallback('widen', true)).toBe('conditional-read');
  });

  // The projection is not built yet, so the host's build fails instead of departing from §5.1.
  it.each([
    ['omit', 'audience: agent\n'],
    ['widen', 'audience: agent\naudience-fallback: widen\n'],
  ])('fails the build on Codex for %s when the projection is enabled there', (_label, extra) => {
    const grid = gridWithConditionalReadVerified('codex');
    const result = projectAudienceForSkills(
      grid,
      'codex',
      [named('review', extra), named('plain')],
      PLUGIN,
    );
    expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
      ['hard', 'projection-not-implemented'],
    ]);
    expect(result.findings[0]?.message).toContain('"review"');
    expect(result.findings[0]?.message).toContain('Codex');
    expect(result.findings[0]?.message).toContain('conditional-read');
    expect(result.outcomes.map((o) => [o.subject, o.implementation])).toEqual([
      ['review', 'unavailable'],
      ['plain', 'native'],
    ]);
    // Neither the prefix nor a rename is built.
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/review' }]);
  });

  it('is not consulted where the host hides the skill natively (Claude Code, verified projection)', () => {
    // The shipped grid records a passing evaluation of the projection on Claude Code.
    const widen = named('review', 'audience: agent\naudience-fallback: widen\n');
    const result = projectAudienceForSkills(GRID, 'claude-code', [widen], PLUGIN);
    expect(result.outcomes[0]).toMatchObject({ implementation: 'native', fidelity: [] });
  });
});

describe('projectAudience: Claude Code', () => {
  const BODY = '# Deploy\n\nRun the deploy.\n';
  const HEAD = '---\nname: deploy\ndescription: Deploys the app.\n';
  const source = (audienceLines: string) => skill('deploy', `${HEAD}${audienceLines}---\n${BODY}`);
  const nativeOutcome = {
    feature: 'skills.audience',
    subject: 'deploy',
    host: 'claude-code',
    implementation: 'native',
    fidelity: [],
    findings: [],
  };

  it('user only: emits disable-model-invocation: true and removes the source key', () => {
    const result = projectAudienceForSkills(
      GRID,
      'claude-code',
      [source('audience: user\n')],
      PLUGIN,
    );
    expect(result.changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content: `${HEAD}disable-model-invocation: true\n---\n${BODY}`,
      },
    ]);
    expect(result.outcomes).toEqual([nativeOutcome]);
    expect(result.findings).toEqual([]);
  });

  it('agent only: emits user-invocable: false and removes both source keys', () => {
    const result = projectAudienceForSkills(
      GRID,
      'claude-code',
      [source('audience: agent\naudience-fallback: widen\n')],
      PLUGIN,
    );
    expect(result.changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content: `${HEAD}user-invocable: false\n---\n${BODY}`,
      },
    ]);
    expect(result.outcomes).toEqual([nativeOutcome]);
    expect(result.findings).toEqual([]);
  });

  it('both, stated: only the source key is removed', () => {
    const result = projectAudienceForSkills(
      GRID,
      'claude-code',
      [source('audience: both\n')],
      PLUGIN,
    );
    expect(result.changes).toEqual([
      { kind: 'write', path: 'skills/deploy/SKILL.md', content: `${HEAD}---\n${BODY}` },
    ]);
    expect(result.outcomes).toEqual([nativeOutcome]);
  });

  it('both, by default: the file is unchanged and the outcome is still reported', () => {
    const result = projectAudienceForSkills(GRID, 'claude-code', [source('')], PLUGIN);
    expect(result.changes).toEqual([]);
    expect(result.outcomes).toEqual([nativeOutcome]);
  });

  it('keeps comments and other keys the author wrote', () => {
    const kept = [
      '# Maintained by the platform team.',
      'name: deploy',
      'description: "Deploys the app: staging first, then production, and only ever from a clean checkout of the main branch."',
    ];
    const authored = skill(
      'deploy',
      [
        '---',
        ...kept,
        'audience: user # typed by a person',
        'allowed-tools: Bash(git status:*)',
        '---',
        'Body.',
        '',
      ].join('\n'),
    );
    const [change] = projectAudienceForSkills(GRID, 'claude-code', [authored], PLUGIN).changes;
    expect(change).toEqual({
      kind: 'write',
      path: 'skills/deploy/SKILL.md',
      content: [
        '---',
        ...kept,
        'allowed-tools: Bash(git status:*)',
        'disable-model-invocation: true',
        '---',
        'Body.',
        '',
      ].join('\n'),
    });
  });
});

describe('projectAudience: Codex', () => {
  it('user only: generates agents/openai.yaml with implicit invocation off', () => {
    const result = projectAudienceForSkills(
      GRID,
      'codex',
      [named('deploy', 'audience: user\n')],
      PLUGIN,
    );
    expect(result.changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content: '---\nname: deploy\ndescription: Does a thing.\n---\nBody.\n',
      },
      {
        kind: 'write',
        path: 'skills/deploy/agents/openai.yaml',
        content: yaml`policy:
  allow_implicit_invocation: false
`,
      },
    ]);
    expect(result.outcomes).toEqual([
      {
        feature: 'skills.audience',
        subject: 'deploy',
        host: 'codex',
        implementation: 'native',
        fidelity: [],
        findings: [],
      },
    ]);
    expect(result.findings).toEqual([]);
  });

  it('user only: keeps what an existing agents/openai.yaml already states', () => {
    const existing = yaml`interface:
  display_name: Deploy
policy:
  allow_implicit_invocation: true
`;
    const authored = skill(
      'deploy',
      '---\nname: deploy\ndescription: Does a thing.\naudience: user\n---\nBody.\n',
      existing,
    );
    const result = projectAudienceForSkills(GRID, 'codex', [authored], PLUGIN);
    expect(result.changes[1]).toEqual({
      kind: 'write',
      path: 'skills/deploy/agents/openai.yaml',
      content: yaml`interface:
  display_name: Deploy
policy:
  allow_implicit_invocation: false
`,
    });
  });

  it('user only: leaves an existing file alone when it already turns implicit invocation off', () => {
    const authored = skill(
      'deploy',
      '---\nname: deploy\ndescription: Does a thing.\naudience: user\n---\nBody.\n',
      'policy:\n  allow_implicit_invocation: false\n',
    );
    const result = projectAudienceForSkills(GRID, 'codex', [authored], PLUGIN);
    expect(result.changes.map((change) => change.kind === 'write' && change.path)).toEqual([
      'skills/deploy/SKILL.md',
    ]);
    expect(result.outcomes[0]).toMatchObject({ implementation: 'native', fidelity: [] });
  });

  it('user only: fails the host when an existing agents/openai.yaml cannot be edited', () => {
    for (const broken of ['policy: [unclosed\n', 'policy: off\n']) {
      const authored = skill(
        'deploy',
        '---\nname: deploy\ndescription: Does a thing.\naudience: user\n---\nBody.\n',
        broken,
      );
      const result = projectAudienceForSkills(GRID, 'codex', [authored], PLUGIN);
      // The restriction cannot be written, so the skill must not be emitted unrestricted.
      expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
      expect(result.outcomes[0]).toMatchObject({
        implementation: 'unavailable',
        fidelity: ['omitted'],
      });
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({ severity: 'hard', code: 'schema-invalid' });
      expect(result.findings[0]?.message).toContain('skills/deploy/agents/openai.yaml');
    }
  });

  it('agent only, default fallback: omits the skill and warns, naming skill and host', () => {
    const result = projectAudienceForSkills(
      GRID,
      'codex',
      [named('review', 'audience: agent\n')],
      PLUGIN,
    );
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/review' }]);
    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]).toMatchObject({
      feature: 'skills.audience',
      subject: 'review',
      host: 'codex',
      implementation: 'unavailable',
      fidelity: ['omitted'],
    });
    expect(result.findings).toHaveLength(1);
    const [warning] = result.findings;
    expect(warning).toMatchObject({
      severity: 'soft',
      code: 'skill-audience-omitted',
      plugin: 'ops',
    });
    expect(warning?.message).toContain('"review"');
    expect(warning?.message).toContain('Codex');
    expect(result.outcomes[0]?.findings).toEqual(result.findings);
  });

  it('agent only, explicit omit: behaves as the default', () => {
    const result = projectAudienceForSkills(
      GRID,
      'codex',
      [named('review', 'audience: agent\naudience-fallback: omit\n')],
      PLUGIN,
    );
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/review' }]);
    expect(result.outcomes[0]).toMatchObject({
      implementation: 'unavailable',
      fidelity: ['omitted'],
    });
  });

  it('agent only, widen: renames the skill and its directory, reported as widened', () => {
    const result = projectAudienceForSkills(
      GRID,
      'codex',
      [named('review', 'audience: agent\naudience-fallback: widen\n')],
      PLUGIN,
    );
    expect(result.changes).toEqual([
      { kind: 'move', from: 'skills/review', to: 'skills/agent-only-review' },
      {
        kind: 'write',
        path: 'skills/agent-only-review/SKILL.md',
        content: '---\nname: agent-only-review\ndescription: Does a thing.\n---\nBody.\n',
      },
    ]);
    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]).toMatchObject({
      feature: 'skills.audience',
      subject: 'review',
      host: 'codex',
      // §4: a restriction the author chose to widen is `projection` with `widened`.
      implementation: 'projection',
      fidelity: ['widened'],
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ severity: 'soft', code: 'skill-audience-widened' });
    expect(result.findings[0]?.message).toContain('"review"');
    expect(result.findings[0]?.message).toContain('Codex');
    expect(result.findings[0]?.message).toContain('agent-only-review');
  });

  it('both: only the source key is removed, and no policy file is generated', () => {
    const result = projectAudienceForSkills(
      GRID,
      'codex',
      [named('deploy', 'audience: both\n')],
      PLUGIN,
    );
    expect(result.changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content: '---\nname: deploy\ndescription: Does a thing.\n---\nBody.\n',
      },
    ]);
    expect(result.outcomes[0]).toMatchObject({ implementation: 'native', fidelity: [] });
    expect(result.findings).toEqual([]);
  });
});

describe('projectAudience: the prefix build failures (§5.1)', () => {
  const WIDEN = 'audience: agent\naudience-fallback: widen\n';

  function failures(skills: SourceSkill[]) {
    const result = projectAudienceForSkills(GRID, 'codex', skills, PLUGIN);
    return { result, hard: result.findings.filter((finding) => finding.severity === 'hard') };
  }

  it('a 53-character name fits with the prefix', () => {
    const name = 'a'.repeat(53);
    const { result, hard } = failures([named(name, WIDEN)]);
    expect(hard).toEqual([]);
    expect(result.changes[0]).toEqual({
      kind: 'move',
      from: `skills/${name}`,
      to: `skills/agent-only-${name}`,
    });
  });

  it('a 54-character name does not: the build fails for the host, naming the skill and the limit', () => {
    const name = 'a'.repeat(54);
    const { result, hard } = failures([named(name, WIDEN)]);
    expect(hard).toHaveLength(1);
    expect(hard[0]).toMatchObject({ severity: 'hard', code: 'skill-audience-prefix-invalid' });
    expect(hard[0]?.message).toContain(`"${name}"`);
    expect(hard[0]?.message).toContain('64');
    // Nothing invalid is emitted for the failing skill.
    expect(result.changes).toEqual([{ kind: 'remove', path: `skills/${name}` }]);
    expect(result.outcomes[0]).toMatchObject({
      implementation: 'unavailable',
      fidelity: ['omitted'],
    });
  });

  it('prefixing foo conflicts with an existing agent-only-foo skill, naming both', () => {
    const { result, hard } = failures([named('agent-only-foo'), named('foo', WIDEN)]);
    expect(hard).toHaveLength(1);
    expect(hard[0]).toMatchObject({ severity: 'hard', code: 'skill-audience-prefix-invalid' });
    expect(hard[0]?.message).toContain('"foo"');
    expect(hard[0]?.message).toContain('"agent-only-foo"');
    // The existing skill is untouched; the conflicting one is not emitted over it.
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/foo' }]);
    expect(result.outcomes.map((outcome) => [outcome.subject, outcome.implementation])).toEqual([
      ['agent-only-foo', 'native'],
      ['foo', 'unavailable'],
    ]);
  });

  it('conflicts with a skill whose directory has the prefixed name, since the directory is renamed too', () => {
    const squatter = skill(
      'agent-only-foo',
      '---\nname: other\ndescription: Does a thing.\n---\nBody.\n',
    );
    const { hard } = failures([squatter, named('foo', WIDEN)]);
    expect(hard).toHaveLength(1);
    expect(hard[0]?.message).toContain('skills/agent-only-foo');
  });

  it('does not conflict with a skill that is left out of the same host', () => {
    const { hard, result } = failures([
      named('agent-only-foo', 'audience: agent\n'),
      named('foo', WIDEN),
    ]);
    expect(hard).toEqual([]);
    expect(result.changes).toContainEqual({
      kind: 'move',
      from: 'skills/foo',
      to: 'skills/agent-only-foo',
    });
  });

  it.each(['Review', 'code--review', 'review-', 'code_review'])(
    'a name outside the grammar (%s) fails the build for the host',
    (name) => {
      const { hard, result } = failures([named(name, WIDEN)]);
      expect(hard).toHaveLength(1);
      expect(hard[0]).toMatchObject({ severity: 'hard', code: 'skill-audience-prefix-invalid' });
      expect(hard[0]?.message).toContain('lowercase letters, digits and single hyphens');
      expect(result.changes).toEqual([{ kind: 'remove', path: `skills/${name}` }]);
    },
  );

  it('the failures apply only where the prefix is used: Claude Code builds the same skills', () => {
    const skills = [named('agent-only-foo'), named('foo', WIDEN), named('a'.repeat(54), WIDEN)];
    const result = projectAudienceForSkills(GRID, 'claude-code', skills, PLUGIN);
    expect(result.findings).toEqual([]);
    expect(result.outcomes.map((outcome) => outcome.implementation)).toEqual([
      'native',
      'native',
      'native',
    ]);
  });
});

describe('projectAudience: a host the grid does not describe (§4.2)', () => {
  const skills = () => [
    named('deploy', 'audience: user\n'),
    named('review', 'audience: agent\naudience-fallback: widen\n'),
    named('broken', 'audience: everyone\n'),
    named('stated', 'audience: both\n'),
    named('plain'),
  ];

  // Decision for hosts outside the grid: nothing there can enforce an audience, so a user-only or
  // agent-only skill, or one with an unusable declaration, is left out; `widen` does not apply,
  // since it is a fallback for the grid's agent-only statement.
  it('leaves out every restricted or unreadable skill, and only strips the keys of the rest', () => {
    const result = projectAudienceForSkills(GRID, undefined, skills(), PLUGIN);
    expect(result.changes).toEqual([
      { kind: 'remove', path: 'skills/deploy' },
      { kind: 'remove', path: 'skills/review' },
      { kind: 'remove', path: 'skills/broken' },
      {
        kind: 'write',
        path: 'skills/stated/SKILL.md',
        content: '---\nname: stated\ndescription: Does a thing.\n---\nBody.\n',
      },
    ]);
    // Such a host reports no outcomes until it is re-expressed against the model.
    expect(result.outcomes).toEqual([]);
  });

  it('warns once per skill left out, naming the skill and the host', () => {
    const { findings } = projectAudienceForSkills(GRID, undefined, skills(), PLUGIN);
    expect(findings.map((f) => [f.severity, f.code, f.plugin])).toEqual([
      ['soft', 'skill-audience-omitted', 'ops'],
      ['soft', 'skill-audience-omitted', 'ops'],
      ['soft', 'skill-audience-omitted', 'ops'],
    ]);
    for (const [index, name] of ['deploy', 'review', 'broken'].entries()) {
      expect(findings[index]?.message).toContain(`"${name}"`);
      expect(findings[index]?.message).toContain('Cursor');
      expect(findings[index]?.message).toContain('left out');
    }
    // An unusable declaration names no audience, so there is nothing to call unenforceable.
    expect(findings[2]?.message).toContain('the audience it intends is unknown');
    expect(findings[2]?.message).not.toContain('enforce');
  });

  it('puts removals before writes, so the list applies one change at a time', () => {
    const { changes } = projectAudienceForSkills(
      GRID,
      undefined,
      [named('alpha', 'audience: both\n'), named('beta', 'audience: user\n')],
      PLUGIN,
    );
    expect(changes.map((change) => change.kind)).toEqual(['remove', 'write']);
  });

  it('changes nothing for a plugin with no declarations', () => {
    expect(projectAudienceForSkills(GRID, undefined, [named('plain')], PLUGIN)).toEqual({
      changes: [],
      outcomes: [],
      findings: [],
      leftOut: [],
    });
  });

  // §3: a restricted skill is left out there; the result names the skills that are not emitted.
  it('names the directories of the skills it leaves out', () => {
    const result = projectAudienceForSkills(
      GRID,
      undefined,
      [named('plain'), named('deploy', 'audience: user\n'), named('triage', 'audience: agent\n')],
      PLUGIN,
    );
    expect(result.leftOut).toEqual(['skills/deploy', 'skills/triage']);
  });
});

describe('projectAudience: a host that installs from the authored source (Vercel)', () => {
  // Vercel scans the authored source, so a skill cannot be left out there: it is kept, with a
  // warning that its restriction cannot be honoured.
  it('keeps every skill, stripping the source keys from the build output', () => {
    const result = projectAudienceForSkills(
      GRID,
      VERCEL,
      [
        named('deploy', 'audience: user\n'),
        named('broken', 'audience: everyone\naudience-fallback: 3\n'),
        named('plain'),
      ],
      PLUGIN,
    );
    expect(result.changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content: '---\nname: deploy\ndescription: Does a thing.\n---\nBody.\n',
      },
      {
        kind: 'write',
        path: 'skills/broken/SKILL.md',
        content: '---\nname: broken\ndescription: Does a thing.\n---\nBody.\n',
      },
    ]);
    expect(result.outcomes).toEqual([]);
  });

  it('warns that the restriction cannot be honoured on Vercel, once per restricted skill', () => {
    const { findings } = projectAudienceForSkills(
      GRID,
      VERCEL,
      [
        named('deploy', 'audience: user\n'),
        named('review', 'audience: agent\n'),
        named('broken', 'audience: everyone\n'),
        named('stated', 'audience: both\n'),
      ],
      PLUGIN,
    );
    expect(findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-audience-unenforced'],
      ['soft', 'skill-audience-unenforced'],
      ['soft', 'skill-audience-unenforced'],
    ]);
    for (const [index, name] of ['deploy', 'review', 'broken'].entries()) {
      expect(findings[index]?.message).toContain(`"${name}"`);
      expect(findings[index]?.message).toContain('cannot be honoured');
      expect(findings[index]?.message).toContain('authored source');
    }
    expect(findings[0]?.message).toContain('declared for the user only');
    expect(findings[2]?.message).toContain('whatever audience it intends cannot be honoured');
    expect(findings[2]?.message).not.toContain('that restriction');
  });
});

describe('projectAudience: an unusable declaration', () => {
  it('leaves the skill out of a host the grid describes, without guessing an audience', () => {
    const broken = named('deploy', 'audience: everyone\n');
    expect(broken.declaration).toBeUndefined();
    for (const host of ['claude-code', 'codex'] as const) {
      const result = projectAudienceForSkills(GRID, host, [broken, named('plain')], PLUGIN);
      expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
      expect(result.outcomes.map((outcome) => outcome.subject)).toEqual(['plain']);
    }
  });
});

describe('removal of the source keys (§5.3)', () => {
  const WRITTEN_AS = [
    ['plain keys', 'audience: agent\naudience-fallback: widen\n'],
    ['quoted keys', '"audience": agent\n\'audience-fallback\': widen\n'],
  ] as const;

  it.each(WRITTEN_AS)(
    'no emitted SKILL.md on any host still carries either key (%s)',
    (_label, widen) => {
      const skills = [
        named('one', 'audience: user\n'),
        named('two', widen),
        named('three', 'audience: agent\naudience-fallback: omit\n'),
        named('four', 'audience: both\naudience-fallback: widen\n'),
      ];
      for (const host of ['claude-code', 'codex', undefined, VERCEL] as const) {
        const { changes } = projectAudienceForSkills(GRID, host, skills, PLUGIN);
        const skillFiles = changes.flatMap((change) =>
          change.kind === 'write' && change.path.endsWith('/SKILL.md') ? [change] : [],
        );
        const removed = changes.filter((change) => change.kind === 'remove');
        // Every skill is either rewritten or left out; none passes through with its source keys.
        expect(skillFiles.length + removed.length).toBe(skills.length);
        for (const change of skillFiles) {
          expect(emittedKeys(change.content)).not.toContain('audience');
          expect(emittedKeys(change.content)).not.toContain('audience-fallback');
        }
      }
    },
  );

  it('keeps the line endings of a CRLF file in the frontmatter it rewrites', () => {
    const crlf = skill(
      'deploy',
      '---\r\nname: deploy\r\ndescription: Does a thing.\r\naudience: user\r\n---\r\nBody.\r\n',
    );
    expect(projectAudienceForSkills(GRID, 'claude-code', [crlf], PLUGIN).changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content:
          '---\r\nname: deploy\r\ndescription: Does a thing.\r\ndisable-model-invocation: true\r\n---\r\nBody.\r\n',
      },
    ]);
    expect(projectAudienceForSkills(GRID, VERCEL, [crlf], PLUGIN).changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content: '---\r\nname: deploy\r\ndescription: Does a thing.\r\n---\r\nBody.\r\n',
      },
    ]);
  });

  it('keeps a comment written above a removed key, and a byte-order mark', () => {
    const authored = skill(
      'deploy',
      '\uFEFF---\n# Who may run this.\naudience: both\n---\nBody.\n',
    );
    expect(projectAudienceForSkills(GRID, 'codex', [authored], PLUGIN).changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content: '\uFEFF---\n# Who may run this.\n---\nBody.\n',
      },
    ]);
  });
});

describe('decideAudience: the evidence gate for a native form (§3, §7)', () => {
  it("does not use a native form the grid marks as needing the author's choice", () => {
    const grid = structuredClone(GRID);
    grid.hosts['claude-code'].skills.audience.userOnly.requiresAuthorChoice = true;
    // No declaration can make that choice, so the default fallback applies: omit.
    expect(decideAudience(grid, 'claude-code', { audience: 'user' }).kind).toBe('omit');
  });

  it('uses a native form while it is unverified', () => {
    expect(decideAudience(GRID, 'claude-code', { audience: 'user' }).kind).toBe('native');
  });
});

/** A failed evaluation of one statement, as the grid records it. */
const FAILED_EVALUATION = {
  kind: 'evaluation',
  ref: 'evals/manifests/99.json',
  arm: 'treatment',
  hostVersion: '2.0.0',
  model: 'test-model',
  n: 10,
  result: 'fail',
  date: '2026-01-15',
} as const;

/** A copy of the shipped grid in which a native audience statement has a failed evaluation. */
function gridWithFailedNative(
  edit: (grid: Grid) => { evidence: unknown[] } | undefined,
  evidence: object = FAILED_EVALUATION,
): Grid {
  const grid = structuredClone(GRID);
  const statement = edit(grid);
  if (statement === undefined) throw new Error('no such statement');
  statement.evidence.push(evidence);
  return grid;
}

// Spec §7: a failing evaluation turns a native mapping's default off, and the build warns, naming
// the statement, the host and the evaluation. The host is then treated as lacking the feature, so
// the skill's fallback applies, or, for an agent-only skill, the conditional-read projection where
// it is enabled (§5.1: widen replaces omission only).
describe('projectAudience: a native form with a failed evaluation (§3, §8)', () => {
  const claudeUserOnly = gridWithFailedNative(
    (grid) => grid.hosts['claude-code'].skills.audience.userOnly,
  );
  // Claude Code's conditional-read projection is enabled in the shipped grid, and where it is, it
  // applies instead of the author's fallback; a failure of it too leaves the fallback to apply.
  const claudeAgentOnly = gridWithFailedNative((grid) => {
    grid.hosts['claude-code'].skills.conditionalRead.evidence.push(FAILED_EVALUATION);
    return grid.hosts['claude-code'].skills.audience.agentOnly;
  });

  it('reaches for the enabled conditional-read projection, which this package cannot build', () => {
    const grid = gridWithFailedNative((g) => g.hosts['claude-code'].skills.audience.agentOnly);
    const result = projectAudienceForSkills(
      grid,
      'claude-code',
      [named('review', 'audience: agent\naudience-fallback: widen\n')],
      PLUGIN,
    );
    expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'native-form-refuted'],
      ['hard', 'projection-not-implemented'],
    ]);
    // The warning describes the refuted native form, not the projection, and does not claim the
    // fallback applies.
    const refuted = result.findings[0];
    const native = grid.hosts['claude-code'].skills.audience.agentOnly.mechanism;
    const projection = grid.hosts['claude-code'].skills.conditionalRead.mechanism;
    expect(refuted?.message).toContain(native);
    expect(refuted?.message).not.toContain(projection);
    expect(refuted?.hint).toContain('conditional-read projection applies');
    expect(refuted?.hint).not.toMatch(/audience-fallback applies/);
  });

  it('does not use the native form by default, and names the failed evaluations', () => {
    expect(decideAudience(claudeUserOnly, 'claude-code', { audience: 'user' })).toEqual({
      kind: 'omit',
      mechanism: claudeUserOnly.hosts['claude-code'].skills.audience.userOnly.mechanism,
      refuted: {
        mechanism: claudeUserOnly.hosts['claude-code'].skills.audience.userOnly.mechanism,
        evaluations: [FAILED_EVALUATION],
      },
    });
  });

  it('leaves a user-only skill out, with the refutation and the omission reported', () => {
    const result = projectAudienceForSkills(
      claudeUserOnly,
      'claude-code',
      [named('deploy', 'audience: user\n')],
      PLUGIN,
    );
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
    const [outcome] = result.outcomes;
    expect(outcome).toMatchObject({
      subject: 'deploy',
      host: 'claude-code',
      implementation: 'unavailable',
      fidelity: ['omitted'],
    });
    expect(outcome?.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'native-form-refuted'],
      ['soft', 'skill-audience-omitted'],
    ]);
    expect(result.findings).toEqual(outcome?.findings);
    const message = outcome?.findings[0]?.message ?? '';
    expect(message).toContain('"deploy"');
    expect(message).toContain('Claude Code');
    expect(message).toContain('skills.audience.userOnly');
    expect(message).toContain('evals/manifests/99.json');
    expect(message).toContain('treatment');
    expect(message).toContain('2.0.0');
    expect(outcome?.findings[0]?.hint).toContain('left out');
  });

  it('keeps an agent-only skill that declares widen under the prefix, reported as widened', () => {
    const result = projectAudienceForSkills(
      claudeAgentOnly,
      'claude-code',
      [named('review', 'audience: agent\naudience-fallback: widen\n')],
      PLUGIN,
    );
    expect(result.changes.map((change) => change.kind)).toEqual(['move', 'write']);
    expect(result.outcomes[0]).toMatchObject({
      implementation: 'projection',
      fidelity: ['widened'],
    });
    expect(result.findings.map((f) => f.code)).toEqual([
      'native-form-refuted',
      'skill-audience-widened',
    ]);
    // The widened warning must not describe the native form, which is exactly what is not emitted.
    const native = claudeAgentOnly.hosts['claude-code'].skills.audience.agentOnly.mechanism;
    expect(result.findings[1]?.message).not.toContain(native);
    expect(result.findings[1]?.message).toContain('failed an evaluation');
    expect(result.findings[0]?.hint).toContain('"agent-only-" prefix');
  });

  it('leaves an agent-only skill without widen out', () => {
    const result = projectAudienceForSkills(
      claudeAgentOnly,
      'claude-code',
      [named('review', 'audience: agent\n')],
      PLUGIN,
    );
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/review' }]);
    expect(result.findings.map((f) => f.code)).toEqual([
      'native-form-refuted',
      'skill-audience-omitted',
    ]);
  });

  // The Codex user-only statement differs by scope; a failure in the scope a plugin skill is read
  // in turns the policy file off, while the shipped failure, in the project scope, does not.
  it('reads the failure from the plugin scope on Codex', () => {
    const failedPlugin = gridWithFailedNative(
      (grid) => grid.hosts.codex.skills.audience.userOnly.scopes?.plugin,
    );
    const failed = projectAudienceForSkills(
      failedPlugin,
      'codex',
      [named('deploy', 'audience: user\n')],
      PLUGIN,
    );
    expect(failed.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
    expect(failed.findings[0]?.message).toContain('plugin scope');

    const shipped = projectAudienceForSkills(
      GRID,
      'codex',
      [named('deploy', 'audience: user\n')],
      PLUGIN,
    );
    expect(shipped.changes.map((change) => change.kind)).toEqual(['write', 'write']);
    expect(shipped.findings.map((f) => f.code)).not.toContain('native-form-refuted');
  });

  it('does not refute a native form over an inconclusive evaluation', () => {
    const grid = gridWithFailedNative((g) => g.hosts['claude-code'].skills.audience.userOnly, {
      ...FAILED_EVALUATION,
      result: 'inconclusive',
    });
    expect(decideAudience(grid, 'claude-code', { audience: 'user' }).kind).toBe('native');
  });
});

describe("the native controls agree with the grid's record of each key (§5.3, §7)", () => {
  it('Claude Code emits the keys the grid lists as emitted there', () => {
    for (const declaration of [
      { audience: 'user' },
      { audience: 'agent', fallback: 'omit' },
    ] as const) {
      const decision = decideAudience(GRID, 'claude-code', declaration);
      if (decision.kind !== 'native' || decision.control?.kind !== 'frontmatter') {
        throw new Error('expected a frontmatter control');
      }
      expect(
        frontmatterHandling(GRID, 'claude-code', decision.control.key, 'plugin'),
      ).toMatchObject({ handling: 'emit', basis: 'listed' });
    }
  });

  it('Codex relocates disable-model-invocation to the policy file the transform writes', () => {
    const handling = frontmatterHandling(GRID, 'codex', 'disable-model-invocation', 'plugin');
    expect(handling).toMatchObject({ handling: 'relocate', basis: 'listed' });
    expect(handling?.target).toContain('agents/openai.yaml');
    expect(handling?.target).toContain('policy.allow_implicit_invocation: false');
    const [, policyFile] = projectAudienceForSkills(
      GRID,
      'codex',
      [named('deploy', 'audience: user\n')],
      PLUGIN,
    ).changes;
    expect(policyFile).toEqual({
      kind: 'write',
      path: 'skills/deploy/agents/openai.yaml',
      content: 'policy:\n  allow_implicit_invocation: false\n',
    });
  });
});

describe('projectAudience: an existing agents/openai.yaml (Codex)', () => {
  const userOnly = (existing: string) =>
    skill(
      'deploy',
      '---\nname: deploy\ndescription: Does a thing.\naudience: user\n---\nBody.\n',
      existing,
    );
  const policyWrite = (existing: string) =>
    projectAudienceForSkills(GRID, 'codex', [userOnly(existing)], PLUGIN).changes.find(
      (change) => change.kind === 'write' && change.path.endsWith('openai.yaml'),
    );

  it('fills a policy key that has no value', () => {
    expect(policyWrite('interface:\n  display_name: Deploy\npolicy:\n')).toMatchObject({
      content: 'interface:\n  display_name: Deploy\npolicy:\n  allow_implicit_invocation: false\n',
    });
  });

  it('keeps CRLF line endings', () => {
    expect(policyWrite('interface:\r\n  display_name: Deploy\r\n')).toMatchObject({
      content:
        'interface:\r\n  display_name: Deploy\r\npolicy:\r\n  allow_implicit_invocation: false\r\n',
    });
  });

  it.each([
    ['- a\n- b\n', 'top level'],
    ['just text\n', 'top level'],
    ['policy: [a]\n', 'at `policy`'],
  ])('says which part of %j is not a mapping', (existing, where) => {
    const result = projectAudienceForSkills(GRID, 'codex', [userOnly(existing)], PLUGIN);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ severity: 'hard', code: 'schema-invalid' });
    expect(result.findings[0]?.message).toContain(where);
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
  });

  it('fails the host when something unusable is at the path, rather than write over it', () => {
    const blocked: SourceSkill = {
      ...userOnly(''),
      codexPolicyFile: { kind: 'unusable', problem: 'is not a regular file' },
    };
    const result = projectAudienceForSkills(GRID, 'codex', [blocked], PLUGIN);
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
    expect(result.findings[0]).toMatchObject({ severity: 'hard', code: 'source-unreadable' });
    expect(result.findings[0]?.message).toContain(
      'skills/deploy/agents/openai.yaml is not a regular file',
    );
    // The file is not needed for an audience Codex honours by default, so it is not an error then.
    const both: SourceSkill = { ...named('deploy'), codexPolicyFile: blocked.codexPolicyFile };
    expect(projectAudienceForSkills(GRID, 'codex', [both], PLUGIN).findings).toEqual([]);
  });
});

describe('projectAudience: the order of changes and what a rename may land on', () => {
  const WIDEN = 'audience: agent\naudience-fallback: widen\n';

  it('moves a directory away before another skill is moved onto its path', () => {
    const { changes, findings } = projectAudienceForSkills(
      GRID,
      'codex',
      [named('a', WIDEN), named('agent-only-a', WIDEN)],
      PLUGIN,
    );
    expect(findings.filter((f) => f.severity === 'hard')).toEqual([]);
    expect(changes.filter((change) => change.kind === 'move')).toEqual([
      { kind: 'move', from: 'skills/agent-only-a', to: 'skills/agent-only-agent-only-a' },
      { kind: 'move', from: 'skills/a', to: 'skills/agent-only-a' },
    ]);
  });

  it('puts removals first, then moves, then writes', () => {
    const { changes } = projectAudienceForSkills(
      GRID,
      'codex',
      [named('a', WIDEN), named('b', 'audience: user\n'), named('z', 'audience: agent\n')],
      PLUGIN,
    );
    expect(changes.map((change) => change.kind)).toEqual([
      'remove',
      'move',
      'write',
      'write',
      'write',
    ]);
  });

  it('a rename may land on the path of a skill the host leaves out', () => {
    const unusable = named('agent-only-a', 'audience: everyone\n');
    const { changes, findings } = projectAudienceForSkills(
      GRID,
      'codex',
      [named('a', WIDEN), unusable],
      PLUGIN,
    );
    expect(findings.filter((f) => f.severity === 'hard')).toEqual([]);
    expect(changes.slice(0, 2)).toEqual([
      { kind: 'remove', path: 'skills/agent-only-a' },
      { kind: 'move', from: 'skills/a', to: 'skills/agent-only-a' },
    ]);
  });

  it('a rename may not land on an entry under skills/ that is not a readable skill', () => {
    const result = projectAudienceForSkills(GRID, 'codex', [named('a', WIDEN)], PLUGIN, [
      'agent-only-a',
    ]);
    const hard = result.findings.filter((f) => f.severity === 'hard');
    expect(hard).toHaveLength(1);
    expect(hard[0]?.code).toBe('skill-audience-prefix-invalid');
    expect(hard[0]?.message).toContain('"a"');
    expect(hard[0]?.message).toContain('skills/agent-only-a');
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/a' }]);
  });

  it('renames that land on each other in a cycle fail, naming both', () => {
    // Each skill's prefixed name is the other's directory.
    const first = skill(
      'agent-only-b',
      `---\nname: a\ndescription: Does a thing.\n${WIDEN}---\nBody.\n`,
    );
    const second = skill(
      'agent-only-a',
      `---\nname: b\ndescription: Does a thing.\n${WIDEN}---\nBody.\n`,
    );
    const result = projectAudienceForSkills(GRID, 'codex', [first, second], PLUGIN);
    const hard = result.findings.filter((f) => f.severity === 'hard');
    expect(hard.map((f) => f.code)).toEqual([
      'skill-audience-prefix-invalid',
      'skill-audience-prefix-invalid',
    ]);
    expect(hard[0]?.message).toContain('"a"');
    expect(hard[0]?.message).toContain('"b"');
    expect(result.changes.every((change) => change.kind === 'remove')).toBe(true);
  });

  it('a skill whose directory already has the prefixed name is renamed in place', () => {
    const inPlace = skill(
      'agent-only-a',
      `---\nname: a\ndescription: Does a thing.\n${WIDEN}---\nBody.\n`,
    );
    const { changes, findings } = projectAudienceForSkills(GRID, 'codex', [inPlace], PLUGIN);
    expect(findings.filter((f) => f.severity === 'hard')).toEqual([]);
    expect(changes).toEqual([
      {
        kind: 'write',
        path: 'skills/agent-only-a/SKILL.md',
        content: '---\nname: agent-only-a\ndescription: Does a thing.\n---\nBody.\n',
      },
    ]);
  });
});

describe('hand-written Claude Code keys beside a declaration (§3, §4.1)', () => {
  const HOSTS = ['claude-code', 'codex', undefined] as const;

  /** The conflict findings per host, as [host label in the message, finding] pairs. */
  function conflicts(extra: string, claudeCodeTargeted = true) {
    return HOSTS.map((host) =>
      projectAudienceForSkills(
        GRID,
        host,
        [named('deploy', extra)],
        PLUGIN,
        [],
        claudeCodeTargeted,
      ).findings.filter((f) => f.code === 'skill-audience-conflict'),
    );
  }

  it.each([
    ['audience: user\nuser-invocable: false\n', 'user-invocable: false'],
    ['audience: agent\ndisable-model-invocation: true\n', 'disable-model-invocation: true'],
  ])('%j leaves nobody able to invoke the skill: a Claude Code finding only', (extra, key) => {
    const [claude, codex, cursor] = conflicts(extra);
    expect(claude).toHaveLength(1);
    expect(claude?.[0]).toMatchObject({ severity: 'soft', plugin: 'ops' });
    expect(claude?.[0]?.message).toContain('"deploy"');
    expect(claude?.[0]?.message).toContain('Claude Code');
    expect(claude?.[0]?.message).toContain(key);
    expect(codex).toEqual([]);
    expect(cursor).toEqual([]);
  });

  it.each([
    ['disable-model-invocation: true\n', 'disable-model-invocation: true'],
    ['audience: both\ndisable-model-invocation: true\n', 'disable-model-invocation: true'],
    ['user-invocable: false\n', 'user-invocable: false'],
    // Claude Code reads these as booleans too: yes, no, on, off, 1 and 0, in any letter case.
    ['disable-model-invocation: yes\n', 'disable-model-invocation: true'],
    ['disable-model-invocation: "true"\n', 'disable-model-invocation: true'],
    ['disable-model-invocation: 1\n', 'disable-model-invocation: true'],
    ['user-invocable: OFF\n', 'user-invocable: false'],
    ['user-invocable: 0\n', 'user-invocable: false'],
  ])(
    '%j restricts on Claude Code only: a finding on a target outside the model, naming it',
    (extra, key) => {
      const [claude, codex, cursor] = conflicts(extra);
      expect(claude).toEqual([]);
      // What another grid host does with the key is the frontmatter transform's to report.
      expect(codex).toEqual([]);
      expect(cursor).toHaveLength(1);
      expect(cursor?.[0]).toMatchObject({ severity: 'soft', plugin: 'ops' });
      expect(cursor?.[0]?.message).toContain('"deploy" on Cursor');
      expect(cursor?.[0]?.message).toContain(key);
    },
  );

  it.each([
    'audience: user\nuser-invocable: no\n',
    'audience: agent\ndisable-model-invocation: On\n',
  ])('%j, in another boolean form, also leaves nobody able to invoke the skill', (extra) => {
    const [claude, codex, cursor] = conflicts(extra);
    expect(claude).toHaveLength(1);
    expect(codex).toEqual([]);
    expect(cursor).toEqual([]);
  });

  it('reports nothing on other hosts when Claude Code is not targeted', () => {
    expect(conflicts('disable-model-invocation: true\n', false)).toEqual([[], [], []]);
  });

  it.each([
    'audience: user\ndisable-model-invocation: true\n',
    'audience: agent\nuser-invocable: false\n',
    'audience: user\ndisable-model-invocation: false\n',
    'user-invocable: true\n',
    // Not one of the boolean forms Claude Code documents, so not read as a restriction here.
    'disable-model-invocation: maybe\n',
    'disable-model-invocation: no\n',
    'user-invocable: "1"\n',
    '',
  ])('accepts %j: the key agrees with the declaration or restricts nothing', (extra) => {
    expect(conflicts(extra)).toEqual([[], [], []]);
  });
});

describe('a rename is checked as a case-insensitive file system sees names', () => {
  const WIDEN = 'audience: agent\naudience-fallback: widen\n';

  it.each(['Agent-Only-A', 'AGENT-ONLY-A', 'agent-only-A'])(
    'may not land on skills/%s, which differs from the prefixed name only in case',
    (entry) => {
      const result = projectAudienceForSkills(GRID, 'codex', [named('a', WIDEN)], PLUGIN, [entry]);
      const hard = result.findings.filter((f) => f.severity === 'hard');
      expect(hard).toHaveLength(1);
      expect(hard[0]?.code).toBe('skill-audience-prefix-invalid');
      expect(hard[0]?.message).toContain(`skills/${entry}`);
      expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/a' }]);
    },
  );

  it('may not land on an entry that differs only in Unicode normalisation', () => {
    const composed = named('caf\u00e9', WIDEN);
    const result = projectAudienceForSkills(GRID, 'codex', [composed], PLUGIN, [
      'agent-only-cafe\u0301',
    ]);
    expect(result.findings.filter((f) => f.severity === 'hard').length).toBeGreaterThan(0);
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/caf\u00e9' }]);
  });

  it('orders a chain of moves whose directories differ in case', () => {
    const upper = skill(
      'Agent-Only-A',
      `---\nname: agent-only-a\ndescription: Does a thing.\n${WIDEN}---\nBody.\n`,
    );
    const { changes, findings } = projectAudienceForSkills(
      GRID,
      'codex',
      [upper, named('a', WIDEN)],
      PLUGIN,
    );
    expect(findings.filter((f) => f.severity === 'hard')).toEqual([]);
    expect(changes.filter((change) => change.kind === 'move')).toEqual([
      { kind: 'move', from: 'skills/Agent-Only-A', to: 'skills/agent-only-agent-only-a' },
      { kind: 'move', from: 'skills/a', to: 'skills/agent-only-a' },
    ]);
  });

  it('does not rename a directory to a name that differs from it only in case', () => {
    const upper = skill(
      'Agent-Only-A',
      `---\nname: a\ndescription: Does a thing.\n${WIDEN}---\nBody.\n`,
    );
    const result = projectAudienceForSkills(GRID, 'codex', [upper], PLUGIN);
    const hard = result.findings.filter((f) => f.severity === 'hard');
    expect(hard).toHaveLength(1);
    expect(hard[0]?.message).toContain('only in letter case');
    expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/Agent-Only-A' }]);
  });
});
