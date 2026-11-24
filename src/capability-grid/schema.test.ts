/**
 * Tests for the capability grid schema: what a grid statement must carry, and how its evidence
 * decides whether it is verified.
 *
 * Every case is written by hand against the unified-model spec, not captured from data. Each
 * negative case asserts the path of the issue for the rule under test, so that a fixture that
 * fails for some other reason cannot pass it.
 *
 * @see ../../docs/specs/unified-model.md section 4 (outcome names), section 5 (skills), section 6
 *   (hooks), section 7 (the grid and its evidence), section 8 (evaluations and the projection gate)
 * @see ../../docs/capability-grid.md
 */
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  evidenceSchema,
  hostFileSchema,
  isVerified,
  momentEntrySchema,
  supportSchema,
  targetsFileSchema,
} from './schema.js';
import type { Evidence } from './schema.js';

const DOC = {
  kind: 'documentation',
  ref: 'https://example.com/docs/hooks',
  date: '2026-11-23',
} as const;

const EVAL = {
  kind: 'evaluation',
  ref: 'evals/manifests/13.json',
  arm: 'implicit',
  hostVersion: '0.171.0',
  model: 'example-model-1',
  n: 10,
  result: 'pass',
  date: '2026-11-23',
} as const;

const NO_POWERS = {
  observe: { granted: false },
  'add-context': { granted: false },
  block: { granted: false },
  'change-input': { granted: false },
  'ask-user': { granted: false },
  'change-output': { granted: false },
} as const;

/** Powers for a moment where a hook runs: ask-user states its safety fact. */
const OBSERVE_ONLY = {
  ...NO_POWERS,
  observe: { granted: true },
  'ask-user': { granted: false, askProceeds: 'unknown' },
} as const;

/** The paths of every issue a parse reports, joined with dots. */
function issuePaths(schema: z.ZodType, value: unknown): string[] {
  const result = schema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
}

/** Asserts that a parse fails, and that one of its issues sits at `path`. */
function expectIssueAt(schema: z.ZodType, value: unknown, path: string): void {
  expect(issuePaths(schema, value)).toContain(path);
}

function support(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    implementation: 'native',
    fidelity: [],
    mechanism: 'A frontmatter key.',
    evidence: [DOC],
    ...overrides,
  };
}

function hostFile(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    host: 'codex',
    skills: {
      audience: { userOnly: support(), agentOnly: support(), both: support() },
      conditionalRead: support({ implementation: 'projection' }),
      dynamicContext: { bodyRewrite: support({ implementation: 'projection' }) },
      invocationForms: [],
      frontmatter: { keys: {} },
      activation: [],
      retention: [],
      limits: [],
    },
    hooks: { moments: {} },
    ...overrides,
  };
}

function skillsWith(patch: Record<string, unknown>): Record<string, unknown> {
  const file = hostFile();
  return { ...file, skills: { ...(file['skills'] as Record<string, unknown>), ...patch } };
}

describe('evidence', () => {
  it('accepts an evaluation with host version, model, sample size and result', () => {
    expect(evidenceSchema.safeParse(EVAL).success).toBe(true);
  });

  // Spec section 7: an evaluation is what verifies an entry, so it must say what it ran on.
  it('rejects an evaluation without hostVersion', () => {
    const { hostVersion: _omit, ...rest } = EVAL;
    expectIssueAt(evidenceSchema, rest, 'hostVersion');
  });

  // Results hold per host version and model, so an evaluation names its model.
  it('rejects an evaluation without model', () => {
    const { model: _omit, ...rest } = EVAL;
    expectIssueAt(evidenceSchema, rest, 'model');
  });

  it('rejects an evaluation without n', () => {
    const { n: _omit, ...rest } = EVAL;
    expectIssueAt(evidenceSchema, rest, 'n');
  });

  it('rejects an evaluation with a sample size of zero', () => {
    expectIssueAt(evidenceSchema, { ...EVAL, n: 0 }, 'n');
  });

  it('rejects an evaluation without a result', () => {
    const { result: _omit, ...rest } = EVAL;
    expectIssueAt(evidenceSchema, rest, 'result');
  });

  it('accepts documentation, source and observation without host version or n', () => {
    for (const kind of ['documentation', 'source', 'observation'] as const) {
      expect(evidenceSchema.safeParse({ ...DOC, kind }).success).toBe(true);
    }
  });

  it('rejects a result on evidence that is not an evaluation', () => {
    expect(evidenceSchema.safeParse({ ...DOC, result: 'pass' }).success).toBe(false);
  });

  it('rejects an unknown evidence kind', () => {
    expectIssueAt(evidenceSchema, { ...DOC, kind: 'hearsay' }, 'kind');
  });

  it('rejects a date that is not an ISO calendar date', () => {
    expectIssueAt(evidenceSchema, { ...DOC, date: '23 Nov 2026' }, 'date');
  });

  it('rejects an empty reference', () => {
    expectIssueAt(evidenceSchema, { ...DOC, ref: ' ' }, 'ref');
  });
});

describe('isVerified', () => {
  const evaluation = (result: 'pass' | 'fail' | 'conclusive' | 'inconclusive'): Evidence => ({
    ...EVAL,
    result,
  });

  // Spec section 7: entries resting on documentation alone are unverified.
  it('does not verify documentation, source or observation', () => {
    expect(isVerified([DOC])).toBe(false);
    expect(isVerified([{ ...DOC, kind: 'source' }])).toBe(false);
    expect(isVerified([{ ...DOC, kind: 'observation', n: 3 }])).toBe(false);
  });

  it('verifies a passing evaluation', () => {
    expect(isVerified([DOC, evaluation('pass')])).toBe(true);
  });

  // Spec section 8: characterisations have a conclusive criterion instead of pass or fail.
  it('verifies a conclusive characterisation', () => {
    expect(isVerified([evaluation('conclusive')])).toBe(true);
  });

  it('does not verify an inconclusive evaluation', () => {
    expect(isVerified([evaluation('inconclusive')])).toBe(false);
  });

  it('does not verify when any evaluation failed, even beside a passing one', () => {
    expect(isVerified([evaluation('pass'), evaluation('fail')])).toBe(false);
  });

  // A conclusive characterisation verifies only the statement it is attached to.
  it('does not count a conclusive result toward inherited evidence', () => {
    expect(isVerified([evaluation('conclusive')], 'inherited')).toBe(false);
    expect(isVerified([evaluation('conclusive')], 'own')).toBe(true);
  });

  it('counts a pass, and refutes on a fail, whether evidence is own or inherited', () => {
    expect(isVerified([evaluation('pass')], 'inherited')).toBe(true);
    expect(isVerified([evaluation('pass'), evaluation('fail')], 'inherited')).toBe(false);
  });

  it('does not verify an empty list', () => {
    expect(isVerified([])).toBe(false);
  });
});

describe('support', () => {
  it('accepts a native mapping with full fidelity', () => {
    expect(supportSchema.safeParse(support()).success).toBe(true);
  });

  it('accepts a projection reported with spec outcome names', () => {
    const value = support({ implementation: 'projection', fidelity: ['late', 'weaker'] });
    expect(supportSchema.safeParse(value).success).toBe(true);
  });

  // Spec section 4: unavailable is reported with exactly [omitted].
  it('accepts an unavailable feature reported as [omitted]', () => {
    const value = support({ implementation: 'unavailable', fidelity: ['omitted'] });
    expect(supportSchema.safeParse(value).success).toBe(true);
  });

  it('rejects an unavailable feature with an empty fidelity list', () => {
    expectIssueAt(supportSchema, support({ implementation: 'unavailable' }), 'fidelity');
  });

  it('rejects an unavailable feature with an outcome beside omitted', () => {
    const value = support({ implementation: 'unavailable', fidelity: ['omitted', 'weaker'] });
    expectIssueAt(supportSchema, value, 'fidelity');
  });

  it('rejects omitted on a native or projected feature', () => {
    expectIssueAt(supportSchema, support({ fidelity: ['omitted'] }), 'fidelity');
    const projection = support({ implementation: 'projection', fidelity: ['late', 'omitted'] });
    expectIssueAt(supportSchema, projection, 'fidelity');
  });

  // Every grid entry records its evidence (spec section 7).
  it('rejects a statement with no evidence', () => {
    expectIssueAt(supportSchema, support({ evidence: [] }), 'evidence');
    const { evidence: _omit, ...rest } = support();
    expectIssueAt(supportSchema, rest, 'evidence');
  });

  // Spec section 4: full fidelity is the empty list; `native` names an implementation.
  it('rejects native as a fidelity outcome', () => {
    expectIssueAt(supportSchema, support({ fidelity: ['native'] }), 'fidelity.0');
  });

  it('rejects a fidelity name the spec does not define', () => {
    expectIssueAt(supportSchema, support({ fidelity: ['partial'] }), 'fidelity.0');
  });

  it('rejects a repeated fidelity outcome', () => {
    expectIssueAt(supportSchema, support({ fidelity: ['weaker', 'weaker'] }), 'fidelity');
  });

  it('rejects an implementation outside native, projection and unavailable', () => {
    expectIssueAt(supportSchema, support({ implementation: 'synthesized' }), 'implementation');
  });

  it('rejects an unknown field', () => {
    expectIssueAt(supportSchema, support({ outcome: 'native' }), '');
  });

  it('accepts the author-choice requirement', () => {
    const value = support({ implementation: 'projection', requiresAuthorChoice: true });
    expect(supportSchema.safeParse(value).success).toBe(true);
  });
});

// Scope overrides apply to every skill statement, not only audience.
describe('scope overrides', () => {
  it('accepts a project and a plugin override, each with its own evidence', () => {
    const scopes = { project: support({ fidelity: ['weaker'] }), plugin: support() };
    expect(supportSchema.safeParse(support({ scopes })).success).toBe(true);
  });

  it('accepts overrides on conditional read and on a dynamic-context mechanism', () => {
    const scoped = support({
      implementation: 'projection',
      scopes: { project: support({ implementation: 'projection' }) },
    });
    const file = skillsWith({ conditionalRead: scoped, dynamicContext: { hook: scoped } });
    expect(hostFileSchema.safeParse(file).success).toBe(true);
  });

  it('rejects a scope the spec does not name', () => {
    // Zod reports an invalid record key at the record.
    expectIssueAt(supportSchema, support({ scopes: { user: support() } }), 'scopes');
  });

  it('rejects an override without evidence', () => {
    const value = support({ scopes: { plugin: support({ evidence: [] }) } });
    expectIssueAt(supportSchema, value, 'scopes.plugin.evidence');
  });

  it('rejects an override that itself has overrides', () => {
    const value = support({ scopes: { plugin: support({ scopes: { project: support() } }) } });
    expectIssueAt(supportSchema, value, 'scopes.plugin');
  });

  // Spec section 5.4: the author's choice belongs to the host form, whatever the scope.
  it('rejects an override that drops the requiresAuthorChoice of its general statement', () => {
    const value = support({
      implementation: 'projection',
      requiresAuthorChoice: true,
      scopes: {
        project: support({ implementation: 'projection', requiresAuthorChoice: true }),
        plugin: support({ implementation: 'projection' }),
      },
    });
    expectIssueAt(supportSchema, value, 'scopes.plugin.requiresAuthorChoice');
    expect(issuePaths(supportSchema, value)).not.toContain('scopes.project.requiresAuthorChoice');
  });

  it('applies the unavailable rule inside an override', () => {
    const value = support({ scopes: { plugin: support({ implementation: 'unavailable' }) } });
    expectIssueAt(supportSchema, value, 'scopes.plugin.fidelity');
  });
});

describe('dynamic context', () => {
  it('rejects a skill entry that records no mechanism', () => {
    expectIssueAt(hostFileSchema, skillsWith({ dynamicContext: {} }), 'skills.dynamicContext');
  });

  it('rejects a mechanism the grid does not define', () => {
    const file = skillsWith({ dynamicContext: { magic: support() } });
    const result = hostFileSchema.safeParse(file);
    const issue = result.error?.issues.find((each) => each.code === 'unrecognized_keys');
    expect(issue?.path).toEqual(['skills', 'dynamicContext']);
  });
});

describe('frontmatter', () => {
  it('accepts listed keys with a rule for unlisted ones', () => {
    const frontmatter = {
      unlisted: { handling: 'remove', evidence: [DOC] },
      keys: { model: { handling: 'emit', evidence: [DOC] } },
    };
    expect(hostFileSchema.safeParse(skillsWith({ frontmatter })).success).toBe(true);
  });

  it('rejects relocate as the rule for unlisted keys, which have no target', () => {
    const frontmatter = { unlisted: { handling: 'relocate', evidence: [DOC] }, keys: {} };
    const file = skillsWith({ frontmatter });
    expectIssueAt(hostFileSchema, file, 'skills.frontmatter.unlisted.handling');
  });

  it('rejects a rule for unlisted keys without evidence', () => {
    const frontmatter = { unlisted: { handling: 'emit', evidence: [] }, keys: {} };
    const file = skillsWith({ frontmatter });
    expectIssueAt(hostFileSchema, file, 'skills.frontmatter.unlisted.evidence');
  });

  it('rejects a relocated key without a target', () => {
    const keys = { 'disable-model-invocation': { handling: 'relocate', evidence: [DOC] } };
    const file = skillsWith({ frontmatter: { keys } });
    expectIssueAt(hostFileSchema, file, 'skills.frontmatter.keys.disable-model-invocation.target');
  });

  it('rejects a target on a key that is not relocated', () => {
    const keys = { model: { handling: 'remove', target: 'elsewhere', evidence: [DOC] } };
    const file = skillsWith({ frontmatter: { keys } });
    expectIssueAt(hostFileSchema, file, 'skills.frontmatter.keys.model.target');
  });

  it('accepts a per-scope override of a key', () => {
    const keys = {
      model: {
        handling: 'remove',
        evidence: [DOC],
        scopes: { plugin: { handling: 'emit', evidence: [DOC] } },
      },
    };
    expect(hostFileSchema.safeParse(skillsWith({ frontmatter: { keys } })).success).toBe(true);
  });

  it('applies the relocation rule inside a scope override', () => {
    const keys = {
      model: {
        handling: 'remove',
        evidence: [DOC],
        scopes: { plugin: { handling: 'relocate', evidence: [DOC] } },
      },
    };
    const file = skillsWith({ frontmatter: { keys } });
    expectIssueAt(hostFileSchema, file, 'skills.frontmatter.keys.model.scopes.plugin.target');
  });
});

describe('moments', () => {
  const native = {
    implementation: 'native',
    nativeEvent: 'PostCompact',
    fidelity: [],
    powers: OBSERVE_ONLY,
    evidence: [DOC],
  };
  const unavailable = {
    implementation: 'unavailable',
    fidelity: ['omitted'],
    powers: NO_POWERS,
    evidence: [DOC],
  };
  const synthesized = {
    implementation: 'projection',
    synthesis: 'Snapshot comparison at each front-door run.',
    fidelity: ['late', 'weaker'],
    powers: OBSERVE_ONLY,
    evidence: [DOC],
  };

  it('accepts a native moment', () => {
    expect(momentEntrySchema.safeParse(native).success).toBe(true);
  });

  it('rejects a native moment without its event', () => {
    const { nativeEvent: _omit, ...rest } = native;
    expectIssueAt(momentEntrySchema, rest, 'nativeEvent');
  });

  it('rejects a moment without evidence', () => {
    expectIssueAt(momentEntrySchema, { ...native, evidence: [] }, 'evidence');
  });

  it('rejects a moment that leaves a power unstated', () => {
    const { 'change-output': _omit, ...powers } = OBSERVE_ONLY;
    expectIssueAt(momentEntrySchema, { ...native, powers }, 'powers.change-output');
  });

  // Spec section 4: only unavailable carries omitted, for moments too.
  it('rejects omitted on a native moment', () => {
    expectIssueAt(momentEntrySchema, { ...native, fidelity: ['omitted'] }, 'fidelity');
  });

  // Spec section 6.5: a synthesized moment is reported as both late and weaker.
  it('accepts a synthesized moment reported as late and weaker', () => {
    expect(momentEntrySchema.safeParse(synthesized).success).toBe(true);
  });

  it('rejects a synthesized moment missing weaker', () => {
    expectIssueAt(momentEntrySchema, { ...synthesized, fidelity: ['late'] }, 'fidelity');
  });

  it('accepts an unavailable moment reported as [omitted] that grants nothing', () => {
    expect(momentEntrySchema.safeParse(unavailable).success).toBe(true);
  });

  it('rejects an unavailable moment with an empty fidelity list', () => {
    expectIssueAt(momentEntrySchema, { ...unavailable, fidelity: [] }, 'fidelity');
  });

  it('rejects an unavailable moment that grants a power', () => {
    const value = { ...unavailable, powers: { ...NO_POWERS, observe: { granted: true } } };
    expectIssueAt(momentEntrySchema, value, 'powers.observe.granted');
  });

  // Spec section 6.4: the build checks need both safety facts wherever a hook runs.
  it('rejects a granted block that does not state blocksOnHandlerFailure', () => {
    const powers = { ...OBSERVE_ONLY, block: { granted: true } };
    expectIssueAt(momentEntrySchema, { ...native, powers }, 'powers.block.blocksOnHandlerFailure');
  });

  it('accepts true, false and unknown for blocksOnHandlerFailure', () => {
    for (const value of [true, false, 'unknown'] as const) {
      const powers = { ...OBSERVE_ONLY, block: { granted: true, blocksOnHandlerFailure: value } };
      expect(momentEntrySchema.safeParse({ ...native, powers }).success).toBe(true);
    }
  });

  it('rejects a moment whose ask-user does not state askProceeds', () => {
    const powers = { ...OBSERVE_ONLY, 'ask-user': { granted: false } };
    expectIssueAt(momentEntrySchema, { ...native, powers }, 'powers.ask-user.askProceeds');
  });

  it('requires the safety facts on a synthesized moment too', () => {
    const powers = { ...OBSERVE_ONLY, block: { granted: true } };
    const value = { ...synthesized, powers };
    expectIssueAt(momentEntrySchema, value, 'powers.block.blocksOnHandlerFailure');
  });

  it('accepts a failure-blocking setting with its minimum host version', () => {
    const block = {
      granted: true,
      blocksOnHandlerFailure: false,
      failureBlockingSetting: { setting: 'onFailure: "block"', minHostVersion: '2.1.295' },
    };
    const value = { ...native, powers: { ...OBSERVE_ONLY, block } };
    expect(momentEntrySchema.safeParse(value).success).toBe(true);
  });

  it('rejects a failure-blocking setting on a block that is not granted', () => {
    const block = {
      granted: false,
      failureBlockingSetting: { setting: 'onFailure: "block"', minHostVersion: '2.1.295' },
    };
    const value = { ...native, powers: { ...OBSERVE_ONLY, block } };
    expectIssueAt(momentEntrySchema, value, 'powers.block.failureBlockingSetting');
  });

  it('rejects a failure-blocking setting where a failing hook already blocks', () => {
    const block = {
      granted: true,
      blocksOnHandlerFailure: true,
      failureBlockingSetting: { setting: 'onFailure: "block"', minHostVersion: '2.1.295' },
    };
    const value = { ...native, powers: { ...OBSERVE_ONLY, block } };
    expectIssueAt(momentEntrySchema, value, 'powers.block.failureBlockingSetting');
  });

  it('rejects a failure-blocking setting without its minimum host version', () => {
    const block = {
      granted: true,
      blocksOnHandlerFailure: false,
      failureBlockingSetting: { setting: 'onFailure: "block"' },
    };
    const value = { ...native, powers: { ...OBSERVE_ONLY, block } };
    expectIssueAt(momentEntrySchema, value, 'powers.block.failureBlockingSetting.minHostVersion');
  });

  it('rejects askProceeds on a power other than ask-user', () => {
    const powers = { ...OBSERVE_ONLY, observe: { granted: true, askProceeds: true } };
    expectIssueAt(momentEntrySchema, { ...native, powers }, 'powers.observe.askProceeds');
  });

  it('rejects blocksOnHandlerFailure on a power other than block', () => {
    const powers = { ...OBSERVE_ONLY, observe: { granted: true, blocksOnHandlerFailure: true } };
    expectIssueAt(
      momentEntrySchema,
      { ...native, powers },
      'powers.observe.blocksOnHandlerFailure',
    );
  });

  it('rejects a failure-blocking setting on a power other than block', () => {
    const setting = { setting: 'onFailure: "block"', minHostVersion: '2.1.295' };
    const powers = { ...OBSERVE_ONLY, observe: { granted: true, failureBlockingSetting: setting } };
    expectIssueAt(
      momentEntrySchema,
      { ...native, powers },
      'powers.observe.failureBlockingSetting',
    );
  });

  it('rejects a power whose own evidence list is empty', () => {
    const powers = { ...OBSERVE_ONLY, observe: { granted: true, evidence: [] } };
    expectIssueAt(momentEntrySchema, { ...native, powers }, 'powers.observe.evidence');
  });

  it('rejects an unknown moment id in a host file', () => {
    const file = hostFile({ hooks: { moments: { 'before-lunch': native } } });
    expectIssueAt(hostFileSchema, file, 'hooks.moments');
  });
});

// Tool scopes hold structured entries a matcher can be compared with.
describe('tool scopes', () => {
  const afterTool = (toolScope: unknown): Record<string, unknown> =>
    hostFile({
      hooks: {
        moments: {
          'after-tool': {
            implementation: 'native',
            nativeEvent: 'PostToolUse',
            fidelity: [],
            powers: OBSERVE_ONLY,
            toolScope,
            evidence: [DOC],
          },
        },
      },
    });
  const beforeTool = (toolScope: unknown): Record<string, unknown> =>
    hostFile({
      hooks: {
        moments: {
          'before-tool': {
            implementation: 'native',
            nativeEvent: 'PreToolUse',
            fidelity: [],
            powers: OBSERVE_ONLY,
            toolScope,
            evidence: [DOC],
          },
        },
      },
    });
  const scope = (covered: unknown[], extra: Record<string, unknown> = {}): unknown => ({
    covered,
    excluded: [],
    outputRewrite: [],
    ...extra,
  });

  it('accepts exact names and patterns with per-tool failed-call coverage and evidence', () => {
    const covered = [
      { tool: 'Bash', coversFailedCalls: true, evidence: [EVAL] },
      { pattern: '^mcp__', coversFailedCalls: 'unknown' },
    ];
    const observed = [{ tool: 'webrun', evidence: [{ ...DOC, kind: 'observation' }] }];
    expect(hostFileSchema.safeParse(afterTool(scope(covered, { observed }))).success).toBe(true);
  });

  it('rejects an entry naming both a tool and a pattern', () => {
    const covered = [{ tool: 'Bash', pattern: '^Bash$', coversFailedCalls: true }];
    expectIssueAt(
      hostFileSchema,
      afterTool(scope(covered)),
      'hooks.moments.after-tool.toolScope.covered.0.tool',
    );
  });

  it('rejects an entry naming neither a tool nor a pattern', () => {
    const covered = [{ note: 'every tool', coversFailedCalls: true }];
    expectIssueAt(
      hostFileSchema,
      afterTool(scope(covered)),
      'hooks.moments.after-tool.toolScope.covered.0.tool',
    );
  });

  it('rejects a pattern that is not a regular expression', () => {
    const covered = [{ pattern: '(', coversFailedCalls: true }];
    expectIssueAt(
      hostFileSchema,
      afterTool(scope(covered)),
      'hooks.moments.after-tool.toolScope.covered.0.pattern',
    );
  });

  it('rejects a covered after-tool entry that does not state failed-call coverage', () => {
    expectIssueAt(
      hostFileSchema,
      afterTool(scope([{ tool: 'Bash' }])),
      'hooks.moments.after-tool.toolScope.covered.0.coversFailedCalls',
    );
  });

  it('rejects failed-call coverage recorded on another moment', () => {
    expectIssueAt(
      hostFileSchema,
      beforeTool(scope([{ tool: 'Bash', coversFailedCalls: true }])),
      'hooks.moments.before-tool.toolScope.covered.0.coversFailedCalls',
    );
  });

  // An evaluated failed-call result for a tool that is only observed must stay readable.
  it('accepts failed-call coverage on an observed after-tool entry', () => {
    const observed = [{ tool: 'webrun', coversFailedCalls: false, evidence: [EVAL] }];
    expect(hostFileSchema.safeParse(afterTool(scope([], { observed }))).success).toBe(true);
  });

  it('rejects failed-call coverage on an observed before-tool entry', () => {
    const observed = [{ tool: 'webrun', coversFailedCalls: false }];
    expectIssueAt(
      hostFileSchema,
      beforeTool(scope([], { observed })),
      'hooks.moments.before-tool.toolScope.observed.0.coversFailedCalls',
    );
  });

  it('accepts aliases on an entry that names a tool', () => {
    const covered = [{ tool: 'apply_patch', aliases: ['Edit', 'Write'] }];
    expect(hostFileSchema.safeParse(beforeTool(scope(covered))).success).toBe(true);
  });

  it('rejects aliases on a pattern entry', () => {
    const covered = [{ pattern: 'mcp__.*', aliases: ['mcp'] }];
    expectIssueAt(
      hostFileSchema,
      beforeTool(scope(covered)),
      'hooks.moments.before-tool.toolScope.covered.0.aliases',
    );
  });

  // Among patterns the first match wins, so nothing can follow a match-all pattern.
  it('rejects an entry after a pattern that matches every tool name', () => {
    const covered = [{ pattern: '.*' }, { pattern: 'mcp__.*' }];
    expectIssueAt(
      hostFileSchema,
      beforeTool(scope(covered)),
      'hooks.moments.before-tool.toolScope.covered.1',
    );
  });

  it('accepts a match-all pattern as the last entry', () => {
    const covered = [{ tool: 'Bash' }, { pattern: '.*' }];
    expect(hostFileSchema.safeParse(beforeTool(scope(covered))).success).toBe(true);
  });

  it('rejects a tool given as a bare string', () => {
    expectIssueAt(
      hostFileSchema,
      beforeTool(scope(['Bash'])),
      'hooks.moments.before-tool.toolScope.covered.0',
    );
  });
});

describe('skill entries', () => {
  it('accepts a minimal host file', () => {
    expect(hostFileSchema.safeParse(hostFile()).success).toBe(true);
  });

  it('rejects a host id outside the spec host set', () => {
    expectIssueAt(hostFileSchema, hostFile({ host: 'cursor' }), 'host');
  });

  it('rejects an activation without evidence', () => {
    const activation = [{ trigger: 'implicit', signal: 'shell-read', evidence: [] }];
    expectIssueAt(hostFileSchema, skillsWith({ activation }), 'skills.activation.0.evidence');
  });

  it('accepts the plugin-qualified $plugin:name form', () => {
    const invocationForms = [{ form: '$plugin:name', scope: 'plugin', evidence: [DOC] }];
    expect(hostFileSchema.safeParse(skillsWith({ invocationForms })).success).toBe(true);
  });

  it('rejects an invocation form outside the spec forms', () => {
    const invocationForms = [{ form: '@name', scope: 'plugin', evidence: [DOC] }];
    const file = skillsWith({ invocationForms });
    expectIssueAt(hostFileSchema, file, 'skills.invocationForms.0.form');
  });

  it('accepts a retention result for one scope', () => {
    const retention = [
      {
        subject: 'hook-context',
        outcome: 'kept',
        appliesTo: 'x',
        scope: 'project',
        evidence: [DOC],
      },
    ];
    expect(hostFileSchema.safeParse(skillsWith({ retention })).success).toBe(true);
  });

  it('rejects a retention outcome outside kept, dropped and truncated', () => {
    const retention = [
      { subject: 'hook-context', outcome: 'lost', appliesTo: 'x', evidence: [DOC] },
    ];
    expectIssueAt(hostFileSchema, skillsWith({ retention }), 'skills.retention.0.outcome');
  });

  // Spec section 5.4: the report records where a retention limit lets output be truncated.
  it('accepts a truncation with its cap', () => {
    const retention = [
      {
        subject: 'body',
        outcome: 'truncated',
        amount: 5000,
        unit: 'tokens',
        appliesTo: 'x',
        evidence: [DOC],
      },
    ];
    expect(hostFileSchema.safeParse(skillsWith({ retention })).success).toBe(true);
  });

  it('rejects a truncation without its cap', () => {
    const retention = [{ subject: 'body', outcome: 'truncated', appliesTo: 'x', evidence: [DOC] }];
    expectIssueAt(hostFileSchema, skillsWith({ retention }), 'skills.retention.0.amount');
  });

  it('rejects a retention amount without a unit', () => {
    const retention = [
      { subject: 'body', outcome: 'dropped', amount: 25000, appliesTo: 'x', evidence: [DOC] },
    ];
    expectIssueAt(hostFileSchema, skillsWith({ retention }), 'skills.retention.0.unit');
  });

  it('rejects a limit without a positive whole amount', () => {
    const limits = [
      { subject: 'explicit-load-body', amount: 0, unit: 'bytes', appliesTo: 'x', evidence: [DOC] },
    ];
    expectIssueAt(hostFileSchema, skillsWith({ limits }), 'skills.limits.0.amount');
  });
});

// Spec sections 4.2 and 7: the grid records known gaps of build targets that are not hosts, apart
// from the hosts, each with evidence.
describe('targetsFileSchema', () => {
  const gap = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    feature: 'skills.audience',
    gap: 'Installs skills from the authored source.',
    evidence: [DOC],
    ...overrides,
  });
  const file = (targets: unknown): unknown => ({ schemaVersion: 1, targets });

  it('accepts a gap with evidence for a target that is not a host', () => {
    expect(targetsFileSchema.safeParse(file({ vercel: { gaps: [gap()] } })).success).toBe(true);
  });

  it('accepts a file that records no gaps', () => {
    expect(targetsFileSchema.safeParse(file({})).success).toBe(true);
  });

  it('rejects a grid host under targets, so nothing about hosts is recorded there', () => {
    expect(targetsFileSchema.safeParse(file({ codex: { gaps: [gap()] } })).success).toBe(false);
  });

  it('rejects a gap without evidence', () => {
    expectIssueAt(
      targetsFileSchema,
      file({ vercel: { gaps: [gap({ evidence: [] })] } }),
      'targets.vercel.gaps.0.evidence',
    );
  });

  it('rejects a feature the model does not name', () => {
    expectIssueAt(
      targetsFileSchema,
      file({ vercel: { gaps: [gap({ feature: 'skills' })] } }),
      'targets.vercel.gaps.0.feature',
    );
  });

  it('rejects an empty gap text', () => {
    expectIssueAt(
      targetsFileSchema,
      file({ vercel: { gaps: [gap({ gap: ' ' })] } }),
      'targets.vercel.gaps.0.gap',
    );
  });

  it('rejects two gaps for one feature', () => {
    expectIssueAt(
      targetsFileSchema,
      file({ vercel: { gaps: [gap(), gap()] } }),
      'targets.vercel.gaps.1.feature',
    );
  });

  it('rejects a target entry with no gaps, and unknown keys', () => {
    expectIssueAt(targetsFileSchema, file({ vercel: { gaps: [] } }), 'targets.vercel.gaps');
    expect(
      targetsFileSchema.safeParse(file({ vercel: { gaps: [gap()], hooks: {} } })).success,
    ).toBe(false);
  });
});
