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
 *   recognise, without an error. Its boolean fields accept `yes`, `no`, `on`, `off`, `1` and `0` in
 *   any letter case, in addition to `true` and `false`.
 * - Codex reads `name`, `description` and `metadata.short-description` and skips every other key.
 *   Its control for implicit invocation is `policy.allow_implicit_invocation` in
 *   `agents/openai.yaml` beside the skill (default `true`). A key Codex keeps but does not read
 *   restricts nothing there.
 * - A hand-written `agents/openai.yaml` is the author's statement about Codex; a declared audience
 *   is the host-neutral intent and overrides it.
 * - A skill that cannot be built for a host without losing a restriction is left out of that host,
 *   and the key's outcome is `unavailable` with the `hard` finding attached.
 * - A frontmatter outcome has the feature `skills.frontmatter` and the subject `<skill>#<key>`.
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

import { describe, expect, it, vi } from 'vitest';

import { loadCapabilityGrid } from '../capability-grid/lookup.js';
import type { Evidence, Grid, HostId } from '../capability-grid/schema.js';
import { parseSkillAudienceDeclaration } from './audience.js';
import { projectFrontmatter } from './frontmatter-transform.js';
import { createDraft } from './model.js';
import type { CodexPolicyFileSource, HostSkillDraft, SourceSkill } from './model.js';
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

/**
 * Runs the frontmatter transform alone on a fresh draft of the skill for `host`. `findings` are
 * every finding about the keys: those that leave the skill out, then the others.
 */
function project(host: HostId, source: SourceSkill, grid: Grid = GRID) {
  const draft = createDraft(source);
  projectFrontmatter(draft, {
    grid,
    host: { kind: 'grid', id: host },
    plugin: PLUGIN,
    skillsEntries: [],
    restrictingHostTargeted: true,
  });
  return {
    draft,
    outcomes: draft.keys.outcomes,
    findings: [...(draft.status === 'emitted' ? [] : draft.status.leftOut), ...draft.keys.findings],
    unrecordedKeys: draft.keys.unrecordedKeys,
  };
}

/** The `SKILL.md` as it stands for the host after the transform. */
function hostFile(result: { readonly draft: HostSkillDraft }) {
  const { draft } = result;
  return { ...draft.source.file, frontmatter: draft.frontmatter ?? draft.source.file.frontmatter };
}

/** The frontmatter keys of the skill as it stands for the host. */
function keys(result: { readonly draft: HostSkillDraft }): string[] {
  return Object.keys(frontmatterValues(hostFile(result)));
}

/** The skill is handed on as authored: emitted, with neither of its files edited. */
function expectAsAuthored(result: { readonly draft: HostSkillDraft }) {
  expect(result.draft.status).toBe('emitted');
  expect(result.draft.frontmatter).toBeUndefined();
  expect(result.draft.policyFileContent).toBeUndefined();
}

/** The skill is handed on as authored, and nothing is reported about its keys. */
function expectUntouched(result: ReturnType<typeof project>, source: SourceSkill) {
  expect(result.draft).toEqual(createDraft(source));
  expect(result.findings).toEqual([]);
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
    expectUntouched(result, source);
  });

  it('keeps a key it does not recognise, which it ignores without an error', () => {
    const source = skill('x-team-owner: ops\n');
    expectUntouched(project('claude-code', source), source);
  });
});

const POLICY_OFF = 'policy:\n  allow_implicit_invocation: false\n';
const KEY = 'disable-model-invocation';

/** What a result looks like when the skill is left out of the host because of `key`. */
function expectLeftOut(
  result: ReturnType<typeof project>,
  source: SourceSkill,
  host: HostId,
  key: string,
  code: string,
) {
  expect(result.findings.map((f) => [f.severity, f.code, f.plugin])).toEqual([
    ['hard', code, 'ops'],
  ]);
  // The skill is handed on untouched, marked to be left out with the finding.
  expect(result.draft.status).toEqual({ leftOut: result.findings });
  expect(result.draft.frontmatter).toBeUndefined();
  expect(result.draft.policyFileContent).toBeUndefined();
  expect(result.draft.source).toBe(source);
  // §4: unavailable is always reported with [omitted]; every hard finding has an outcome.
  expect(result.outcomes).toEqual([
    {
      feature: 'skills.frontmatter',
      subject: `deploy#${key}`,
      host,
      implementation: 'unavailable',
      fidelity: ['omitted'],
      findings: result.findings,
    },
  ]);
  expect(result.unrecordedKeys).toEqual([]);
}

describe('Codex relocates disable-model-invocation to agents/openai.yaml (§5.3)', () => {
  it('true: turns implicit invocation off in a generated policy file and takes the key out', () => {
    const result = project('codex', skill('disable-model-invocation: true\n'));
    expect(keys(result)).toEqual(['name', 'description']);
    expect(result.draft.frontmatter).toBeDefined();
    expect(result.draft.policyFileContent).toBe(POLICY_OFF);
    // The host has its own form for the key: native, at full fidelity (§4).
    expect(result.outcomes).toEqual([
      {
        feature: 'skills.frontmatter',
        subject: 'deploy#disable-model-invocation',
        host: 'codex',
        implementation: 'native',
        fidelity: [],
        findings: [],
      },
    ]);
    expect(result.findings).toEqual([]);
    expect(result.unrecordedKeys).toEqual([]);
  });

  // Claude Code: "Boolean fields accept yes, no, on, off, 1, and 0 in any letter case".
  it.each(['True', 'TRUE', 'yes', 'Yes', 'YES', 'on', 'ON', '1', '"true"', '"yes"', '"1"'])(
    'carries %s, which Claude Code reads as true, like true',
    (value) => {
      const result = project('codex', skill(`disable-model-invocation: ${value}\n`));
      expect(keys(result)).toEqual(['name', 'description']);
      expect(result.draft.policyFileContent).toBe(POLICY_OFF);
      expect(result.findings).toEqual([]);
      expect(result.outcomes.map((o) => [o.subject, o.implementation])).toEqual([
        ['deploy#disable-model-invocation', 'native'],
      ]);
    },
  );

  it('true: keeps what an existing policy file states', () => {
    const existing = 'interface:\n  display_name: Deploy\npolicy:\n  products: [codex]\n';
    const result = project(
      'codex',
      skill('disable-model-invocation: true\n', { kind: 'file', content: existing }),
    );
    expect(result.draft.policyFileContent).toBe(
      'interface:\n  display_name: Deploy\npolicy:\n  products: [ codex ]\n  allow_implicit_invocation: false\n',
    );
  });

  it('true: leaves a policy file alone that already turns implicit invocation off', () => {
    const existing: CodexPolicyFileSource = { kind: 'file', content: POLICY_OFF };
    const result = project('codex', skill('disable-model-invocation: true\n', existing));
    expect(result.draft.policyFileContent).toBeUndefined();
    expect(keys(result)).toEqual(['name', 'description']);
  });

  it('true: keeps the CRLF line endings and the byte-order mark of an existing policy file', () => {
    const result = project(
      'codex',
      skill('disable-model-invocation: true\n', {
        kind: 'file',
        content: '﻿interface:\r\n  display_name: Deploy\r\n',
      }),
    );
    expect(result.draft.policyFileContent).toBe(
      '﻿interface:\r\n  display_name: Deploy\r\npolicy:\r\n  allow_implicit_invocation: false\r\n',
    );
  });

  // False states the Codex default, and Codex does not read the key: nothing needs writing.
  it.each(['false', 'False', 'no', 'NO', 'off', '0', '"false"'])(
    'leaves %s, which states the Codex default, where it is: no write, no report',
    (value) => {
      const source = skill(`disable-model-invocation: ${value}\n`);
      expectUntouched(project('codex', source), source);
    },
  );

  it('false: does not turn implicit invocation back on in a file that turns it off', () => {
    const existing: CodexPolicyFileSource = { kind: 'file', content: POLICY_OFF };
    const result = project('codex', skill('disable-model-invocation: false\n', existing));
    expect(result.draft.policyFileContent).toBeUndefined();
  });

  it('reads a quoted key as the same key', () => {
    const result = project('codex', skill('"disable-model-invocation": true\n'));
    expect(keys(result)).toEqual(['name', 'description']);
    expect(result.draft.policyFileContent).toBe(POLICY_OFF);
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
    'leaves the skill out of Codex and fails the build when %s: the restriction is not dropped (§3)',
    (_case, policyFile, code) => {
      const source = skill('disable-model-invocation: true\n', policyFile);
      const result = project('codex', source);
      expectLeftOut(result, source, 'codex', KEY, code);
      const message = result.findings[0]?.message ?? '';
      expect(message).toContain('skill "deploy" on Codex');
      expect(message).toContain('skills/deploy/agents/openai.yaml');
      expect(message).toContain('"disable-model-invocation"');
      expect(message).toContain('left out');
      // One sentence: no source excerpt or caret diagram from the YAML reader.
      expect(message).not.toContain('\n');
    },
  );

  it.each(['yes please', '2', 'enabled', '[true]', '~'])(
    'keeps a value Claude Code does not document as a boolean (%s) and warns, naming the key',
    (value) => {
      const source = skill(`disable-model-invocation: ${value}\n`);
      const result = project('codex', source);
      expectAsAuthored(result);
      expect(result.outcomes).toEqual([]);
      expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
        ['soft', 'schema-invalid'],
      ]);
      expect(result.findings[0]?.message).toContain('skill "deploy" on Codex');
      expect(result.findings[0]?.message).toContain('"disable-model-invocation"');
    },
  );
});

describe('a hand-written agents/openai.yaml that allows implicit invocation (Codex)', () => {
  const ALLOWS = 'interface:\n  display_name: Deploy\npolicy:\n  allow_implicit_invocation: true\n';

  it('wins over the relocated key: the file is kept, with a warning naming both statements', () => {
    const source = skill('disable-model-invocation: true\n', { kind: 'file', content: ALLOWS });
    const result = project('codex', source);
    expectAsAuthored(result);
    expect(result.outcomes).toEqual([]);
    expect(result.findings.map((f) => [f.severity, f.code, f.plugin])).toEqual([
      ['soft', 'skill-audience-conflict', 'ops'],
    ]);
    const message = result.findings[0]?.message ?? '';
    expect(message).toContain('skill "deploy" on Codex');
    expect(message).toContain('"disable-model-invocation"');
    expect(message).toContain('skills/deploy/agents/openai.yaml');
    expect(message).toContain('policy.allow_implicit_invocation: true');
  });

  it('also wins when the audience is stated as both', () => {
    const source = skill('audience: both\ndisable-model-invocation: yes\n', {
      kind: 'file',
      content: ALLOWS,
    });
    const result = project('codex', source);
    expectAsAuthored(result);
    expect(result.findings.map((f) => f.code)).toEqual(['skill-audience-conflict']);
  });

  it('does not win over a declared user-only audience, which is the host-neutral intent', () => {
    const result = project(
      'codex',
      skill('audience: user\ndisable-model-invocation: true\n', { kind: 'file', content: ALLOWS }),
    );
    expect(result.findings).toEqual([]);
    expect(keys(result)).toEqual(['name', 'description', 'audience']);
    expect(result.draft.policyFileContent).toBe(
      'interface:\n  display_name: Deploy\npolicy:\n  allow_implicit_invocation: false\n',
    );
  });

  it('a file that does not state the policy key is not a statement about it', () => {
    const result = project(
      'codex',
      skill('disable-model-invocation: true\n', {
        kind: 'file',
        content: 'policy:\n  products: []\n',
      }),
    );
    expect(result.findings).toEqual([]);
    expect(keys(result)).toEqual(['name', 'description']);
  });
});

describe('a relocated key that restricts the skill to the other audience (Codex, §3)', () => {
  it('warns that an agent-only skill can then only be invoked by the user there', () => {
    const result = project(
      'codex',
      skill('audience: agent\naudience-fallback: widen\ndisable-model-invocation: true\n'),
    );
    expect(result.draft.policyFileContent).toBe(POLICY_OFF);
    expect(result.findings.map((f) => [f.severity, f.code, f.plugin])).toEqual([
      ['soft', 'skill-audience-conflict', 'ops'],
    ]);
    const message = result.findings[0]?.message ?? '';
    expect(message).toContain('skill "deploy" on Codex');
    expect(message).toContain('"disable-model-invocation"');
    expect(message).toContain('declared audience is agent');
  });

  it.each(['', 'audience: both\n', 'audience: user\n'])(
    'does not warn when the declaration is %j, which the key agrees with or narrows',
    (declared) => {
      const result = project('codex', skill(`${declared}disable-model-invocation: true\n`));
      expect(result.findings).toEqual([]);
    },
  );
});

describe('Codex keeps the keys it does not read (§5.3)', () => {
  it('keeps a key that only configures the skill, with no finding', () => {
    const source = skill(
      'allowed-tools: Bash\nmodel: inherit\nmetadata:\n  short-description: Ship it\nx-team-owner: ops\n',
    );
    expectUntouched(project('codex', source), source);
  });

  // Codex ignores these keys, so keeping them has the effect of removing them (§3).
  it.each([
    ['paths', '"src/**"'],
    ['disallowed-tools', 'AskUserQuestion'],
    ['user-invocable', 'false'],
    ['user-invocable', 'no'],
    ['user-invocable', 'OFF'],
    ['user-invocable', '0'],
    ['user-invocable', '"false"'],
    // Not a boolean: what was meant is unknown, and the safe reading is a restriction.
    ['user-invocable', 'never'],
  ])('warns that %s: %s restricts nothing there, and keeps the key', (key, value) => {
    const source = skill(`${key}: ${value}\n`);
    const result = project('codex', source);
    expectAsAuthored(result);
    expect(result.outcomes).toEqual([]);
    expect(result.findings.map((f) => [f.severity, f.code, f.plugin])).toEqual([
      ['soft', 'skill-frontmatter-unenforced', 'ops'],
    ]);
    expect(result.findings[0]?.message).toContain('skill "deploy" on Codex');
    expect(result.findings[0]?.message).toContain(`"${key}"`);
  });

  it('warns once for each restricting key of a skill', () => {
    const result = project('codex', skill('paths: "src/**"\ndisallowed-tools: Bash\n'));
    expect(result.findings.map((f) => f.code)).toEqual([
      'skill-frontmatter-unenforced',
      'skill-frontmatter-unenforced',
    ]);
  });

  it.each(['true', 'yes', 'On', '1'])(
    'does not warn for user-invocable: %s, the default, which restricts nothing',
    (value) => {
      expect(project('codex', skill(`user-invocable: ${value}\n`)).findings).toEqual([]);
    },
  );

  it('does not warn on Claude Code, which reads every one of those keys', () => {
    const source = skill('paths: "src/**"\ndisallowed-tools: Bash\nuser-invocable: false\n');
    expect(project('claude-code', source).findings).toEqual([]);
  });
});

describe('a host that accepts only the floor: keys are removed (Claude.ai, §5.3)', () => {
  it('keeps the six keys a skill upload accepts', () => {
    const source = skill(
      'license: MIT\ncompatibility: Needs git.\nmetadata:\n  owner: ops\nallowed-tools: Bash\n',
    );
    expectUntouched(project('claude-ai-chat', source), source);
  });

  it.each(['claude-ai-chat', 'claude-ai-cowork'] as const)(
    'removes a key that only configures the skill on %s, with a warning and an outcome',
    (host) => {
      const result = project(host, skill('model: inherit\nlicense: MIT\nwhen_to_use: Often.\n'));
      expect(keys(result)).toEqual(['name', 'description', 'license']);
      expect(result.draft.frontmatter).toBeDefined();
      expect(result.draft.status).toBe('emitted');
      expect(result.outcomes.map((o) => [o.feature, o.subject, o.host, o.implementation])).toEqual([
        ['skills.frontmatter', 'deploy#model', host, 'unavailable'],
        ['skills.frontmatter', 'deploy#when_to_use', host, 'unavailable'],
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
    ['disable-model-invocation', 'yes'],
    ['disable-model-invocation', '1'],
    ['disable-model-invocation', '"true"'],
    ['user-invocable', 'false'],
    ['user-invocable', 'off'],
    ['user-invocable', '"false"'],
    ['disallowed-tools', 'Bash'],
    ['paths', '"src/**"'],
    // Not a boolean: what was meant is unknown, and the safe reading is a restriction.
    ['disable-model-invocation', 'always'],
  ])(
    'leaves the skill out and fails the host rather than drop %s: %s, which restricts the skill (§3)',
    (key, value) => {
      const source = skill(`${key}: ${value}\nmodel: inherit\n`);
      const result = project('claude-ai-chat', source);
      expectLeftOut(result, source, 'claude-ai-chat', key, 'skill-frontmatter-removed');
      expect(result.findings[0]?.message).toContain('skill "deploy" on Claude.ai Chat');
      expect(result.findings[0]?.message).toContain(`"${key}"`);
    },
  );

  it.each([
    ['disable-model-invocation', 'false'],
    ['disable-model-invocation', 'no'],
    ['disable-model-invocation', '0'],
    ['user-invocable', 'true'],
    ['user-invocable', 'YES'],
    ['user-invocable', '1'],
  ])('only warns for %s: %s, the default, which restricts nothing', (key, value) => {
    const result = project('claude-ai-chat', skill(`${key}: ${value}\n`));
    expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
      ['soft', 'skill-frontmatter-removed'],
    ]);
    expect(keys(result)).toEqual(['name', 'description']);
    expect(result.draft.status).toBe('emitted');
  });

  it('reports every restricting key that causes the skill to be left out', () => {
    const source = skill('paths: "src/**"\nuser-invocable: false\n');
    const result = project('claude-ai-chat', source);
    expect(result.findings.map((f) => f.severity)).toEqual(['hard', 'hard']);
    expect(result.draft.status).toEqual({ leftOut: result.findings });
    expect(result.outcomes.map((o) => o.subject)).toEqual([
      'deploy#paths',
      'deploy#user-invocable',
    ]);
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
    expect(result.findings[0]?.message).toContain('"allowed-tools"');
    expect(result.findings[0]?.message).toContain('Codex');
    expect(keys(result)).toEqual(['name', 'description']);
    expect(result.outcomes.map((o) => [o.subject, o.implementation, o.fidelity])).toEqual([
      ['deploy#allowed-tools', 'unavailable', ['omitted']],
    ]);
  });

  it('leaves the source keys to the audience transform, whatever the rule for unlisted keys', () => {
    const result = project(
      'claude-ai-chat',
      skill('audience: agent\naudience-fallback: widen\nmodel: inherit\n'),
    );
    expect(keys(result)).toEqual(['name', 'description', 'audience', 'audience-fallback']);
    expect(result.outcomes.map((o) => o.subject)).toEqual(['deploy#model']);
  });

  it('keeps a comment written above a removed key, a byte-order mark and CRLF line endings', () => {
    const source = fromText(
      '﻿---\r\nname: deploy\r\n# which model\r\nmodel: inherit\r\ndescription: Deploys.\r\n---\r\nBody.\r\n',
    );
    const result = project('claude-ai-chat', source);
    expect(renderSkillFile(hostFile(result))).toBe(
      '﻿---\r\nname: deploy\r\n# which model\r\ndescription: Deploys.\r\n---\r\nBody.\r\n',
    );
  });

  // The feature is one closed identifier; whatever the author wrote as a key goes in the subject.
  it.each(['x.y', 'a key with spaces', '<<', 'skills.audience'])(
    'reports the key %j in the subject, never in the feature',
    (key) => {
      const result = project('claude-ai-chat', skill(`"${key}": 1\n`));
      expect(result.outcomes.map((o) => [o.feature, o.subject])).toEqual([
        ['skills.frontmatter', `deploy#${key}`],
      ]);
    },
  );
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
    expectAsAuthored(project('claude-ai-chat', source, grid));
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
  it('leaves the skill out when its frontmatter cannot be written once a key is removed', () => {
    const source = skill('model: &m\n  name: inherit\nmetadata: *m\n');
    const result = project('claude-ai-chat', source);
    expect(result.draft.status).toEqual({ leftOut: result.findings });
    expect(result.draft.frontmatter).toBeUndefined();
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

  it('reads a restricting value through an alias', () => {
    const result = project(
      'codex',
      skill('metadata:\n  flag: &on true\ndisable-model-invocation: *on\n'),
    );
    expect(keys(result)).toEqual(['name', 'description', 'metadata']);
    expect(result.draft.policyFileContent).toBe(POLICY_OFF);
  });

  it('passes a file without frontmatter and empty frontmatter', () => {
    for (const content of ['# Deploy\n', '---\n---\nBody.\n']) {
      const source = fromText(content);
      expectUntouched(project('claude-ai-chat', source), source);
    }
  });

  it('passes a skill whose audience declaration cannot be used, which no grid host emits', () => {
    const source = skill('audience: everyone\ndisable-model-invocation: true\n');
    expect(source.declaration).toBeUndefined();
    expectUntouched(project('codex', source), source);
  });

  // A claude.ai upload rejects any key outside its six, whatever the key's YAML type.
  describe('keys that are not plain strings', () => {
    const ODD_KEYS = '1: one\n~: nothing\ntrue: yes\n? [a, b]\n: pair\n';

    it('are removed, each with a warning, on a host whose rule is to remove unlisted keys', () => {
      const result = project('claude-ai-chat', skill(ODD_KEYS));
      expect(keys(result)).toEqual(['name', 'description']);
      expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
        ['soft', 'skill-frontmatter-removed'],
        ['soft', 'skill-frontmatter-removed'],
        ['soft', 'skill-frontmatter-removed'],
        ['soft', 'skill-frontmatter-removed'],
      ]);
      const subjects = result.outcomes.map((o) => o.subject);
      // A scalar key is named as written; a collection key by its JSON form.
      expect(subjects).toEqual(['deploy#1', 'deploy#~', 'deploy#true', 'deploy#["a","b"]']);
      expect(result.outcomes.every((o) => o.feature === 'skills.frontmatter')).toBe(true);
    });

    it('are kept on a host whose rule is to keep unlisted keys', () => {
      const source = skill(ODD_KEYS);
      expectUntouched(project('codex', source), source);
    });

    it('print no process warning when read', () => {
      const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
      try {
        project('claude-ai-chat', skill(ODD_KEYS));
        project('codex', skill(ODD_KEYS));
        expect(emitWarning).not.toHaveBeenCalled();
      } finally {
        emitWarning.mockRestore();
      }
    });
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

describe('a hand-written invocation key a host does not read, beside a declared audience', () => {
  // The key says what the declaration says: the host is built from the declaration, and the
  // audience outcome reports how it fared.
  it('does not warn where the key restricts the skill to the declared audience', () => {
    const result = project(
      'codex',
      skill('audience: agent\naudience-fallback: widen\nuser-invocable: false\n'),
    );
    expect(result.findings).toEqual([]);
  });

  // The key keeps the user out; on Codex, which does not read it, the user can invoke the skill.
  it.each(['false', 'no', '0'])(
    'warns where user-invocable: %s contradicts a declared user-only audience, on Codex alone',
    (value) => {
      const source = skill(`audience: user\nuser-invocable: ${value}\n`);
      const result = project('codex', source);
      expectAsAuthored(result);
      expect(result.findings.map((f) => [f.severity, f.code, f.plugin])).toEqual([
        ['soft', 'skill-audience-conflict', 'ops'],
      ]);
      const message = result.findings[0]?.message ?? '';
      expect(message).toContain('skill "deploy" on Codex');
      expect(message).toContain('"user-invocable"');
      expect(message).toContain('declared audience is user');
    },
  );

  it('does not warn for user-invocable: true beside a declared user-only audience', () => {
    expect(project('codex', skill('audience: user\nuser-invocable: true\n')).findings).toEqual([]);
  });

  it('still warns about a key that restricts something else', () => {
    const result = project('codex', skill('audience: user\npaths: "src/**"\n'));
    expect(result.findings.map((f) => f.code)).toEqual(['skill-frontmatter-unenforced']);
  });
});

describe('the conflict messages name a file that exists where the author looks', () => {
  it('a relocated key on an agent-only skill names the file beside the skill, not a source path', () => {
    // A widened skill's directory is renamed in the output, so its source path is not there.
    const result = project(
      'codex',
      skill('audience: agent\naudience-fallback: widen\ndisable-model-invocation: true\n'),
    );
    const message = result.findings[0]?.message ?? '';
    expect(message).toContain('agents/openai.yaml beside the skill');
    expect(message).not.toContain('skills/deploy/');
  });

  it('a hand-written policy file that wins is named by its source path, the file to edit', () => {
    const result = project(
      'codex',
      skill('disable-model-invocation: true\n', {
        kind: 'file',
        content: 'policy:\n  allow_implicit_invocation: true\n',
      }),
    );
    expect(result.findings[0]?.message).toContain('skills/deploy/agents/openai.yaml');
  });

  it('an invalid policy file is described in one clause, with no trailing colon', () => {
    const result = project(
      'codex',
      skill('disable-model-invocation: true\n', { kind: 'file', content: 'policy: [unclosed\n' }),
    );
    const message = result.findings[0]?.message ?? '';
    expect(message).toMatch(/is not valid YAML: [^\n]*[^:\s], so the frontmatter key/);
  });
});

describe('a hand-written policy stated through an alias (Codex resolves aliases)', () => {
  it('wins over the relocated key like a literal true', () => {
    const source = skill('disable-model-invocation: true\n', {
      kind: 'file',
      content: 'x: &t true\npolicy:\n  allow_implicit_invocation: *t\n',
    });
    const result = project('codex', source);
    expectAsAuthored(result);
    expect(result.findings.map((f) => f.code)).toEqual(['skill-audience-conflict']);
  });
});

// Claude Code documents `1` and `0`; other spellings of those numbers are not documented booleans.
describe('numbers that are not spelled 1 or 0', () => {
  it.each(['1.0', '0x1', '+1', '0.0', '-0', '0x0', '0o0'])(
    'keeps disable-model-invocation: %s on Codex with a warning, as an unknown value',
    (value) => {
      const source = skill(`disable-model-invocation: ${value}\n`);
      const result = project('codex', source);
      expectAsAuthored(result);
      expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
        ['soft', 'schema-invalid'],
      ]);
    },
  );

  it.each(['0.0', '-0', '0x0'])(
    'does not read user-invocable: %s as false-or-true: it counts as a restriction',
    (value) => {
      const result = project('codex', skill(`user-invocable: ${value}\n`));
      expect(result.findings.map((f) => f.code)).toEqual(['skill-frontmatter-unenforced']);
    },
  );

  it.each(['0.0', '-0'])(
    'does not read disable-model-invocation: %s as "no restriction" where the key is removed',
    (value) => {
      const result = project('claude-ai-chat', skill(`disable-model-invocation: ${value}\n`));
      expect(result.findings.map((f) => f.severity)).toEqual(['hard']);
    },
  );
});

// A key with no value, or an empty list, names no path and no tool: it restricts nothing.
describe('paths and disallowed-tools that hold nothing', () => {
  it.each([
    'paths:\n',
    'paths: []\n',
    'paths: ""\n',
    'disallowed-tools:\n',
    'disallowed-tools: []\n',
  ])(
    '%j is not a restriction: no warning on Codex, and only a soft removal on Claude.ai',
    (line) => {
      expect(project('codex', skill(line)).findings).toEqual([]);
      const removed = project('claude-ai-chat', skill(line));
      expect(removed.findings.map((f) => [f.severity, f.code])).toEqual([
        ['soft', 'skill-frontmatter-removed'],
      ]);
      expect(removed.draft.status).toBe('emitted');
    },
  );

  it('a list with an entry is a restriction', () => {
    expect(project('codex', skill('paths: ["src/**"]\n')).findings.map((f) => f.code)).toEqual([
      'skill-frontmatter-unenforced',
    ]);
  });
});

// "One outcome per authored feature and subject": no two keys of a skill share a subject.
describe('keys that are written alike', () => {
  it('gives a quoted "1" and a plain 1 different subjects', () => {
    const result = project('claude-ai-chat', skill('"1": a\n1: b\n'));
    expect(result.outcomes.map((o) => o.subject)).toEqual(['deploy#1', 'deploy#1 (2)']);
    expect(keys(result)).toEqual(['name', 'description']);
  });

  it('names an alias used as a key by the alias', () => {
    const result = project('claude-ai-chat', skill('metadata:\n  k: &k owner\n*k : ops\n'));
    expect(result.outcomes.map((o) => o.subject)).toEqual(['deploy#*k']);
  });
});
