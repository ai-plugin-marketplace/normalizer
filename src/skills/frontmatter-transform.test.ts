/**
 * Tests for the frontmatter transform: what a build does with each frontmatter key an author wrote,
 * per host.
 *
 * Expected values are written from the unified model and the hosts' own documentation, not from
 * the transform's output:
 *
 * - §5.3: emitting, relocating or removing each key per host is a correctness requirement of every
 *   build; `audience` and `audience-fallback` exist only in the source and belong to the audience
 *   transform.
 * - §3: a restriction is never relaxed on a host without the author having chosen that.
 * - §4: `unavailable` is always reported with `[omitted]`.
 * - §7: what each host does with a key is read from the capability grid.
 * - Claude Code accepts every key of its frontmatter reference and ignores a key it does not
 *   recognise, without an error.
 * - Codex reads `name`, `description` and `metadata.short-description` and skips every other key.
 *   Its control for implicit invocation is `policy.allow_implicit_invocation` in
 *   `agents/openai.yaml` beside the skill (default `true`).
 * - A claude.ai skill upload accepts only `name`, `description`, `license`, `compatibility`,
 *   `metadata` and `allowed-tools`; any other key is an upload error.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 4, 5.3 and 7
 * @see https://code.claude.com/docs/en/skills.md#frontmatter-reference
 * @see https://code.claude.com/docs/en/skills.md#using-skill-frontmatter-outside-claude-code
 * @see https://learn.chatgpt.com/docs/build-skills.md#optional-metadata
 * @see https://github.com/openai/codex/blob/ccf9be8cc458bd6b8336fe84d68d8893f2691a5e/codex-rs/skills/src/parser.rs
 * @see https://agentskills.io/specification
 */

import { describe, expect, it } from 'vitest';

import { loadCapabilityGrid } from '../capability-grid/lookup.js';
import type { Evidence, Grid, HostId } from '../capability-grid/schema.js';
import type { CodexPolicyFileSource, SourceSkill } from './audience-transform.js';
import { parseSkillAudienceDeclaration } from './audience.js';
import { projectFrontmatterForHost } from './frontmatter-transform.js';
import { frontmatterValues, parseSkillFile, renderSkillFile } from './skill-file.js';

const GRID = loadCapabilityGrid();
const PLUGIN = 'ops';
const DOC: Evidence = { kind: 'documentation', ref: 'https://example.com', date: '2026-01-15' };

/** A skill named `deploy` with the given extra frontmatter lines, as the reader builds it. */
function skill(extra: string, codexPolicyFile: CodexPolicyFileSource = { kind: 'absent' }) {
  return fromText(
    `---\nname: deploy\ndescription: Deploys.\n${extra}---\nBody.\n`,
    codexPolicyFile,
  );
}

function fromText(
  content: string,
  codexPolicyFile: CodexPolicyFileSource = { kind: 'absent' },
): SourceSkill {
  const parsed = parseSkillFile(content);
  if (!parsed.ok) throw new Error(parsed.problem);
  const values = frontmatterValues(parsed.file);
  return {
    dir: 'skills/deploy',
    name: 'deploy',
    file: parsed.file,
    declaration: parseSkillAudienceDeclaration(values, { skill: 'deploy' }).declaration,
    codexPolicyFile,
  };
}

function project(host: HostId, source: SourceSkill, grid: Grid = GRID) {
  return projectFrontmatterForHost(grid, host, source, PLUGIN);
}

/** The frontmatter keys of the skill as it stands for the host. */
function keys(result: { readonly skill: SourceSkill }): string[] {
  return Object.keys(frontmatterValues(result.skill.file));
}

function editedGrid(edit: (grid: Grid) => void): Grid {
  const grid = structuredClone(GRID);
  edit(grid);
  return grid;
}

/** Every key of the Claude Code frontmatter reference, each with a valid value. */
const CLAUDE_CODE_KEYS =
  'when_to_use: When deploying.\nargument-hint: "[env]"\narguments: env\n' +
  'disable-model-invocation: true\nuser-invocable: true\nallowed-tools: Bash(git *)\n' +
  'disallowed-tools: AskUserQuestion\nmodel: inherit\neffort: high\ncontext: fork\n' +
  'agent: general-purpose\nbackground: false\nhooks: {}\npaths: "src/**"\nshell: bash\n' +
  'metadata:\n  owner: ops\nlicense: MIT\ncompatibility: Needs git.\n';

describe('Claude Code keeps every key (§5.3)', () => {
  it('keeps every key of its frontmatter reference, and reports nothing', () => {
    const source = skill(CLAUDE_CODE_KEYS);
    const result = project('claude-code', source);
    expect(result).toEqual({ skill: source, outcomes: [], findings: [], unrecordedKeys: [] });
    expect(result.skill).toBe(source);
  });

  it('keeps a key it does not recognise, which it ignores without an error', () => {
    const source = skill('x-team-owner: ops\n');
    expect(project('claude-code', source)).toEqual({
      skill: source,
      outcomes: [],
      findings: [],
      unrecordedKeys: [],
    });
  });
});

describe('Codex relocates disable-model-invocation to agents/openai.yaml (§5.3)', () => {
  it('true: turns implicit invocation off in a generated policy file and takes the key out', () => {
    const result = project('codex', skill('disable-model-invocation: true\n'));
    expect(keys(result)).toEqual(['name', 'description']);
    expect(result.skill.fileEdited).toBe(true);
    expect(result.skill.codexPolicyFile).toEqual({
      kind: 'file',
      content: 'policy:\n  allow_implicit_invocation: false\n',
      edited: true,
    });
    // The host has its own form for the key: native, at full fidelity (§4).
    expect(result.outcomes).toEqual([
      {
        feature: 'skills.frontmatter.disable-model-invocation',
        subject: 'deploy',
        host: 'codex',
        implementation: 'native',
        fidelity: [],
        findings: [],
      },
    ]);
    expect(result.findings).toEqual([]);
    expect(result.unrecordedKeys).toEqual([]);
  });

  it('true: keeps what an existing policy file states', () => {
    const existing = 'interface:\n  display_name: Deploy\npolicy:\n  products: [codex]\n';
    const result = project(
      'codex',
      skill('disable-model-invocation: true\n', { kind: 'file', content: existing }),
    );
    expect(result.skill.codexPolicyFile).toEqual({
      kind: 'file',
      content:
        'interface:\n  display_name: Deploy\npolicy:\n  products: [ codex ]\n  allow_implicit_invocation: false\n',
      edited: true,
    });
  });

  it('true: leaves a policy file alone that already turns implicit invocation off', () => {
    const existing: CodexPolicyFileSource = {
      kind: 'file',
      content: 'policy:\n  allow_implicit_invocation: false\n',
    };
    const result = project('codex', skill('disable-model-invocation: true\n', existing));
    expect(result.skill.codexPolicyFile).toBe(existing);
    expect(keys(result)).toEqual(['name', 'description']);
  });

  it('true: keeps the CRLF line endings of an existing policy file', () => {
    const result = project(
      'codex',
      skill('disable-model-invocation: true\n', {
        kind: 'file',
        content: 'interface:\r\n  display_name: Deploy\r\n',
      }),
    );
    expect(result.skill.codexPolicyFile).toMatchObject({
      content:
        'interface:\r\n  display_name: Deploy\r\npolicy:\r\n  allow_implicit_invocation: false\r\n',
    });
  });

  it('false: states the Codex default, so the key is taken out and no policy file is written', () => {
    const result = project('codex', skill('disable-model-invocation: false\n'));
    expect(keys(result)).toEqual(['name', 'description']);
    expect(result.skill.codexPolicyFile).toEqual({ kind: 'absent' });
    expect(result.outcomes.map((o) => [o.feature, o.implementation, o.fidelity])).toEqual([
      ['skills.frontmatter.disable-model-invocation', 'native', []],
    ]);
    expect(result.findings).toEqual([]);
  });

  it('false: does not turn implicit invocation back on in a file that turns it off', () => {
    const existing: CodexPolicyFileSource = {
      kind: 'file',
      content: 'policy:\n  allow_implicit_invocation: false\n',
    };
    const result = project('codex', skill('disable-model-invocation: false\n', existing));
    expect(result.skill.codexPolicyFile).toBe(existing);
  });

  it('reads a quoted key as the same key', () => {
    const result = project('codex', skill('"disable-model-invocation": true\n'));
    expect(keys(result)).toEqual(['name', 'description']);
    expect(result.skill.codexPolicyFile).toMatchObject({ kind: 'file', edited: true });
  });

  it.each([
    [
      'something unusable is at the path',
      { kind: 'unusable', problem: 'is not a regular file' },
      'source-unreadable',
    ],
    [
      'the file is not valid YAML',
      { kind: 'file', content: 'policy: [unclosed\n' },
      'schema-invalid',
    ],
    ['policy is not a mapping', { kind: 'file', content: 'policy: off\n' }, 'schema-invalid'],
    ['the top level is a list', { kind: 'file', content: '- a\n' }, 'schema-invalid'],
  ] as const)(
    'fails the host and keeps the key when %s: the restriction is not dropped (§3)',
    (_case, policyFile, code) => {
      const source = skill('disable-model-invocation: true\n', policyFile);
      const result = project('codex', source);
      expect(result.skill).toBe(source);
      expect(result.outcomes).toEqual([]);
      expect(result.findings.map((f) => [f.severity, f.code, f.plugin])).toEqual([
        ['hard', code, 'ops'],
      ]);
      expect(result.findings[0]?.message).toContain('skill "deploy" on Codex');
      expect(result.findings[0]?.message).toContain('skills/deploy/agents/openai.yaml');
      expect(result.findings[0]?.message).toContain('"disable-model-invocation"');
    },
  );

  it.each(['"true"', 'yes please', '1', '[true]', '~'])(
    'keeps a value that is not a boolean (%s) and warns, naming the key',
    (value) => {
      const source = skill(`disable-model-invocation: ${value}\n`);
      const result = project('codex', source);
      expect(result.skill).toBe(source);
      expect(result.outcomes).toEqual([]);
      expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
        ['soft', 'schema-invalid'],
      ]);
      expect(result.findings[0]?.message).toContain('skill "deploy" on Codex');
      expect(result.findings[0]?.message).toContain('"disable-model-invocation"');
    },
  );
});

describe('Codex keeps the keys it does not read, which it skips (§5.3)', () => {
  it('keeps every other key, with no finding', () => {
    const source = skill(
      'user-invocable: false\nallowed-tools: Bash\nmodel: inherit\nmetadata:\n  short-description: Ship it\nx-team-owner: ops\n',
    );
    expect(project('codex', source)).toEqual({
      skill: source,
      outcomes: [],
      findings: [],
      unrecordedKeys: [],
    });
  });
});

describe('a host that accepts only the floor: keys are removed (Claude.ai, §5.3)', () => {
  it('keeps the six keys a skill upload accepts', () => {
    const source = skill(
      'license: MIT\ncompatibility: Needs git.\nmetadata:\n  owner: ops\nallowed-tools: Bash\n',
    );
    expect(project('claude-ai-chat', source)).toEqual({
      skill: source,
      outcomes: [],
      findings: [],
      unrecordedKeys: [],
    });
  });

  it.each(['claude-ai-chat', 'claude-ai-cowork'] as const)(
    'removes a key that only configures the skill on %s, with a warning and an outcome',
    (host) => {
      const result = project(host, skill('model: inherit\nlicense: MIT\nwhen_to_use: Often.\n'));
      expect(keys(result)).toEqual(['name', 'description', 'license']);
      expect(result.skill.fileEdited).toBe(true);
      expect(result.outcomes.map((o) => [o.feature, o.subject, o.host, o.implementation])).toEqual([
        ['skills.frontmatter.model', 'deploy', host, 'unavailable'],
        ['skills.frontmatter.when_to_use', 'deploy', host, 'unavailable'],
      ]);
      // §4: unavailable is always reported with [omitted].
      expect(result.outcomes.map((o) => o.fidelity)).toEqual([['omitted'], ['omitted']]);
      expect(result.findings.map((f) => [f.severity, f.code, f.plugin])).toEqual([
        ['soft', 'skill-frontmatter-removed', 'ops'],
        ['soft', 'skill-frontmatter-removed', 'ops'],
      ]);
      expect(result.findings[0]?.message).toContain('skill "deploy"');
      expect(result.findings[0]?.message).toContain('"model"');
      expect(result.outcomes[0]?.findings).toEqual([result.findings[0]]);
    },
  );

  it.each([
    ['disable-model-invocation', 'true'],
    ['user-invocable', 'false'],
    ['disallowed-tools', 'Bash'],
    ['paths', '"src/**"'],
    // What the author meant is unknown; the safe reading is that a restriction was meant.
    ['disable-model-invocation', '"true"'],
    ['user-invocable', '"false"'],
  ])(
    'fails the host rather than silently drop %s: %s, which restricts the skill (§3)',
    (key, value) => {
      const result = project('claude-ai-chat', skill(`${key}: ${value}\n`));
      expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
        ['hard', 'skill-frontmatter-removed'],
      ]);
      expect(result.findings[0]?.message).toContain('skill "deploy" on Claude.ai Chat');
      expect(result.findings[0]?.message).toContain(`"${key}"`);
      expect(result.outcomes.map((o) => [o.feature, o.implementation, o.fidelity])).toEqual([
        [`skills.frontmatter.${key}`, 'unavailable', ['omitted']],
      ]);
      expect(result.outcomes[0]?.findings).toEqual(result.findings);
    },
  );

  it.each([
    ['disable-model-invocation', 'false'],
    ['user-invocable', 'true'],
  ])('only warns for %s: %s, the default, which restricts nothing', (key, value) => {
    const result = project('claude-ai-chat', skill(`${key}: ${value}\n`));
    expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-frontmatter-removed'],
    ]);
    expect(keys(result)).toEqual(['name', 'description']);
  });

  // `allowed-tools` pre-approves tools; without it the skill asks more, the safe direction (§3).
  it('only warns for allowed-tools on a host whose form cannot carry it', () => {
    const grid = editedGrid((g) => {
      g.hosts.codex.skills.frontmatter.keys['allowed-tools'] = {
        handling: 'remove',
        evidence: [DOC],
      };
    });
    const result = project('codex', skill('allowed-tools: Read Grep\n'), grid);
    expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-frontmatter-removed'],
    ]);
    expect(keys(result)).toEqual(['name', 'description']);
    expect(result.outcomes.map((o) => [o.feature, o.implementation, o.fidelity])).toEqual([
      ['skills.frontmatter.allowed-tools', 'unavailable', ['omitted']],
    ]);
    expect(result.findings[0]?.message).toContain('"allowed-tools"');
    expect(result.findings[0]?.message).toContain('Codex');
  });

  it('leaves the source keys to the audience transform, whatever the rule for unlisted keys', () => {
    const result = project(
      'claude-ai-chat',
      skill('audience: agent\naudience-fallback: widen\nmodel: inherit\n'),
    );
    expect(keys(result)).toEqual(['name', 'description', 'audience', 'audience-fallback']);
    expect(result.outcomes.map((o) => o.feature)).toEqual(['skills.frontmatter.model']);
  });

  it('keeps a comment written above a removed key, a byte-order mark and CRLF line endings', () => {
    const source = fromText(
      '﻿---\r\nname: deploy\r\n# which model\r\nmodel: inherit\r\ndescription: Deploys.\r\n---\r\nBody.\r\n',
    );
    const result = project('claude-ai-chat', source);
    expect(renderSkillFile(result.skill.file)).toBe(
      '﻿---\r\nname: deploy\r\n# which model\r\ndescription: Deploys.\r\n---\r\nBody.\r\n',
    );
  });
});

describe('what the grid says decides, not the host (§7)', () => {
  it('uses the statement for a skill installed with a plugin where the grid differs by scope', () => {
    const grid = editedGrid((g) => {
      g.hosts['claude-ai-chat'].skills.frontmatter.keys['model'] = {
        handling: 'remove',
        evidence: [DOC],
        scopes: { plugin: { handling: 'emit', evidence: [DOC] } },
      };
    });
    const source = skill('model: inherit\n');
    expect(project('claude-ai-chat', source, grid).skill).toBe(source);
  });

  it('keeps a key and names it where the grid records no rule for unlisted keys', () => {
    const grid = editedGrid((g) => {
      delete g.hosts.codex.skills.frontmatter.unlisted;
    });
    const source = skill('model: inherit\ndisable-model-invocation: true\nx-team-owner: ops\n');
    const result = project('codex', source, grid);
    expect(result.unrecordedKeys).toEqual(['model', 'x-team-owner']);
    expect(keys(result)).toEqual(['name', 'description', 'model', 'x-team-owner']);
    expect(result.findings).toEqual([]);
  });

  it('refuses a relocation the grid records but this package cannot write, rather than drop the key', () => {
    const grid = editedGrid((g) => {
      g.hosts.codex.skills.frontmatter.keys['model'] = {
        handling: 'relocate',
        target: '`agents/openai.yaml`, as `model`',
        evidence: [DOC],
      };
    });
    expect(() => project('codex', skill('model: inherit\n'), grid)).toThrow(
      /"model" is relocated on Codex/,
    );
    // A skill that does not state the key is unaffected.
    expect(project('codex', skill(''), grid).findings).toEqual([]);
  });
});

describe('author input never makes the transform throw', () => {
  it('reports frontmatter that cannot be written once a key another key refers to is removed', () => {
    const source = skill('model: &m\n  name: inherit\nmetadata: *m\n');
    const result = project('claude-ai-chat', source);
    expect(result.skill).toBe(source);
    expect(result.outcomes).toEqual([]);
    expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
      ['hard', 'source-unreadable'],
    ]);
    expect(result.findings[0]?.message).toContain('skills/deploy/SKILL.md');
  });

  it('accepts an anchor on a source key that only a removed key refers to', () => {
    // Both keys leave the file: `audience` through the audience transform, `model` here.
    const result = project('claude-ai-chat', skill('audience: &a user\nmodel: *a\n'));
    expect(keys(result)).toEqual(['name', 'description', 'audience']);
    expect(result.findings.map((f) => f.severity)).toEqual(['soft']);
  });

  it('passes a file without frontmatter, empty frontmatter and keys that are not strings', () => {
    for (const content of [
      '# Deploy\n',
      '---\n---\nBody.\n',
      '---\n1: one\n? [a, b]\n: c\n---\n',
    ]) {
      const source = fromText(content);
      expect(project('claude-ai-chat', source)).toEqual({
        skill: source,
        outcomes: [],
        findings: [],
        unrecordedKeys: [],
      });
    }
  });

  it('does not mistake an inherited object property for a restricting or listed key', () => {
    const result = project('claude-ai-chat', skill('toString: x\nconstructor: y\n'));
    expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-frontmatter-removed'],
      ['soft', 'skill-frontmatter-removed'],
    ]);
    expect(keys(result)).toEqual(['name', 'description']);
  });
});
