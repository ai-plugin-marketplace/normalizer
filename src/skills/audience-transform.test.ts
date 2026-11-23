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
 * - §9: the implementation value of the prefix (currently `projection`), and which of `widen` and
 *   an enabled conditional-read projection applies, are open.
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

import { loadCapabilityGrid } from '../capability-grid/lookup.js';
import type { Grid, HostId } from '../capability-grid/schema.js';
import {
  decideAudience,
  projectAudienceForHost,
  resolveAgentOnlyFallback,
} from './audience-transform.js';
import type { SourceSkill } from './audience-transform.js';
import { parseSkillAudienceDeclaration } from './audience.js';
import { frontmatterValues, parseSkillFile } from './skill-file.js';

const yaml = String.raw;

const GRID = loadCapabilityGrid();
const PLUGIN = 'ops';

/** Builds a source skill from its directory name and `SKILL.md` text, as the entry point does. */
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
    codexPolicyFile,
  };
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

describe('resolveAgentOnlyFallback: the conditional-read projection (§5.1, §9)', () => {
  it('omits by default and prefixes with widen while the projection is not enabled', () => {
    expect(resolveAgentOnlyFallback('omit', false, 'codex')).toBe('omit');
    expect(resolveAgentOnlyFallback('widen', false, 'codex')).toBe('prefix');
  });

  it('does not choose between widen and an enabled projection (§9 open question)', () => {
    expect(() => resolveAgentOnlyFallback('widen', true, 'codex')).toThrow(
      /audience-fallback: widen.*conditional-read projection is enabled for Codex/s,
    );
  });

  it('does not silently omit where the projection is enabled but cannot be built', () => {
    expect(() => resolveAgentOnlyFallback('omit', true, 'codex')).toThrow(
      /cannot build that projection/,
    );
  });

  it('is reached through the grid: a verified projection on Codex stops the build', () => {
    const grid = gridWithConditionalReadVerified('codex');
    const widen = named('review', 'audience: agent\naudience-fallback: widen\n');
    const omit = named('review', 'audience: agent\n');
    expect(() => projectAudienceForHost(grid, 'codex', [widen], PLUGIN)).toThrow(/section 9/);
    expect(() => projectAudienceForHost(grid, 'codex', [omit], PLUGIN)).toThrow(
      /cannot build that projection/,
    );
  });

  it('is not consulted where the host hides the skill natively (Claude Code, verified projection)', () => {
    // The shipped grid records a passing evaluation of the projection on Claude Code.
    const widen = named('review', 'audience: agent\naudience-fallback: widen\n');
    const result = projectAudienceForHost(GRID, 'claude-code', [widen], PLUGIN);
    expect(result.outcomes[0]).toMatchObject({ implementation: 'native', fidelity: [] });
  });
});

describe('projectAudienceForHost: Claude Code', () => {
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
    const result = projectAudienceForHost(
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
    const result = projectAudienceForHost(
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
    const result = projectAudienceForHost(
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
    const result = projectAudienceForHost(GRID, 'claude-code', [source('')], PLUGIN);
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
    const [change] = projectAudienceForHost(GRID, 'claude-code', [authored], PLUGIN).changes;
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

describe('projectAudienceForHost: Codex', () => {
  it('user only: generates agents/openai.yaml with implicit invocation off', () => {
    const result = projectAudienceForHost(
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
    const result = projectAudienceForHost(GRID, 'codex', [authored], PLUGIN);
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
    const result = projectAudienceForHost(GRID, 'codex', [authored], PLUGIN);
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
      const result = projectAudienceForHost(GRID, 'codex', [authored], PLUGIN);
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
    const result = projectAudienceForHost(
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
    const result = projectAudienceForHost(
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
    const result = projectAudienceForHost(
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
      // §9 leaves the implementation value of the prefix open; the spec's current letter is a
      // projection the author opted into.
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
    const result = projectAudienceForHost(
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

describe('projectAudienceForHost: the prefix build failures (§5.1)', () => {
  const WIDEN = 'audience: agent\naudience-fallback: widen\n';

  function failures(skills: SourceSkill[]) {
    const result = projectAudienceForHost(GRID, 'codex', skills, PLUGIN);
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
    const result = projectAudienceForHost(GRID, 'claude-code', skills, PLUGIN);
    expect(result.findings).toEqual([]);
    expect(result.outcomes.map((outcome) => outcome.implementation)).toEqual([
      'native',
      'native',
      'native',
    ]);
  });
});

describe('projectAudienceForHost: a host the grid does not describe (§4.2)', () => {
  it('removes the two source keys, changes nothing else, and reports nothing', () => {
    const skills = [
      named('deploy', 'audience: user\n'),
      named('review', 'audience: agent\naudience-fallback: widen\n'),
      named('plain'),
    ];
    const result = projectAudienceForHost(GRID, undefined, skills, PLUGIN);
    expect(result).toEqual({
      changes: [
        {
          kind: 'write',
          path: 'skills/deploy/SKILL.md',
          content: '---\nname: deploy\ndescription: Does a thing.\n---\nBody.\n',
        },
        {
          kind: 'write',
          path: 'skills/review/SKILL.md',
          content: '---\nname: review\ndescription: Does a thing.\n---\nBody.\n',
        },
      ],
      outcomes: [],
      findings: [],
    });
  });

  it('removes the keys even when their values are not a usable declaration', () => {
    const result = projectAudienceForHost(
      GRID,
      undefined,
      [named('deploy', 'audience: everyone\naudience-fallback: 3\n')],
      PLUGIN,
    );
    expect(result.changes).toEqual([
      {
        kind: 'write',
        path: 'skills/deploy/SKILL.md',
        content: '---\nname: deploy\ndescription: Does a thing.\n---\nBody.\n',
      },
    ]);
  });
});

describe('projectAudienceForHost: an unusable declaration', () => {
  it('leaves the skill out of a host the grid describes, without guessing an audience', () => {
    const broken = named('deploy', 'audience: everyone\n');
    expect(broken.declaration).toBeUndefined();
    for (const host of ['claude-code', 'codex'] as const) {
      const result = projectAudienceForHost(GRID, host, [broken, named('plain')], PLUGIN);
      expect(result.changes).toEqual([{ kind: 'remove', path: 'skills/deploy' }]);
      expect(result.outcomes.map((outcome) => outcome.subject)).toEqual(['plain']);
    }
  });
});

describe('removal of the source keys (§5.3)', () => {
  it('no emitted SKILL.md on any host still carries audience or audience-fallback', () => {
    const skills = [
      named('one', 'audience: user\n'),
      named('two', 'audience: agent\naudience-fallback: widen\n'),
      named('three', 'audience: agent\naudience-fallback: omit\n'),
      named('four', 'audience: both\naudience-fallback: widen\n'),
    ];
    for (const host of ['claude-code', 'codex', undefined] as const) {
      const { changes } = projectAudienceForHost(GRID, host, skills, PLUGIN);
      const written = changes.filter((change) => change.kind === 'write');
      const removed = changes.filter((change) => change.kind === 'remove');
      // Every skill is either rewritten or left out; none passes through with its source keys.
      const skillFiles = written.filter((change) => change.path.endsWith('/SKILL.md'));
      expect(skillFiles.length + removed.length).toBe(skills.length);
      for (const change of skillFiles) {
        expect(change.content).not.toMatch(/^audience(-fallback)?:/m);
      }
    }
  });
});
