/**
 * Tests for the capability grid schema: what a grid statement must carry, and how its evidence
 * decides whether it is verified.
 *
 * Every case is written by hand against the unified-model spec, not captured from data.
 *
 * @see ../../docs/specs/unified-model.md section 4 (outcome names), section 6 (hooks), section 7
 *   (the grid and its evidence), section 8 (evaluations and the projection gate)
 * @see ../../docs/capability-grid.md
 */
import { describe, expect, it } from 'vitest';
import {
  evidenceSchema,
  hostFileSchema,
  isVerified,
  momentEntrySchema,
  supportSchema,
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

const OBSERVE_ONLY = { ...NO_POWERS, observe: { granted: true } } as const;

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
      dynamicContext: support({ implementation: 'projection' }),
      invocationForms: [],
      frontmatter: {},
      activation: [],
      limits: [],
    },
    hooks: { moments: {} },
    ...overrides,
  };
}

describe('evidence', () => {
  it('accepts an evaluation with host version, sample size and result', () => {
    expect(evidenceSchema.safeParse(EVAL).success).toBe(true);
  });

  // Spec section 7: an evaluation is what verifies an entry, so it must say what it ran on.
  it('rejects an evaluation without hostVersion', () => {
    const { hostVersion: _omit, ...rest } = EVAL;
    expect(evidenceSchema.safeParse(rest).success).toBe(false);
  });

  it('rejects an evaluation without n', () => {
    const { n: _omit, ...rest } = EVAL;
    expect(evidenceSchema.safeParse(rest).success).toBe(false);
  });

  it('rejects an evaluation with a sample size of zero', () => {
    expect(evidenceSchema.safeParse({ ...EVAL, n: 0 }).success).toBe(false);
  });

  it('rejects an evaluation without a result', () => {
    const { result: _omit, ...rest } = EVAL;
    expect(evidenceSchema.safeParse(rest).success).toBe(false);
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
    expect(evidenceSchema.safeParse({ ...DOC, kind: 'hearsay' }).success).toBe(false);
  });

  it('rejects a date that is not an ISO calendar date', () => {
    expect(evidenceSchema.safeParse({ ...DOC, date: '23 Nov 2026' }).success).toBe(false);
  });

  it('rejects an empty reference', () => {
    expect(evidenceSchema.safeParse({ ...DOC, ref: ' ' }).success).toBe(false);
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

  // Every grid entry records its evidence (spec section 7).
  it('rejects a statement with no evidence', () => {
    expect(supportSchema.safeParse(support({ evidence: [] })).success).toBe(false);
    const { evidence: _omit, ...rest } = support();
    expect(supportSchema.safeParse(rest).success).toBe(false);
  });

  // Spec section 4: full fidelity is the empty list; `native` names an implementation.
  it('rejects native as a fidelity outcome', () => {
    expect(supportSchema.safeParse(support({ fidelity: ['native'] })).success).toBe(false);
  });

  it('rejects a fidelity name the spec does not define', () => {
    expect(supportSchema.safeParse(support({ fidelity: ['partial'] })).success).toBe(false);
  });

  it('rejects a repeated fidelity outcome', () => {
    expect(supportSchema.safeParse(support({ fidelity: ['weaker', 'weaker'] })).success).toBe(
      false,
    );
  });

  it('rejects an implementation outside native, projection and unavailable', () => {
    expect(supportSchema.safeParse(support({ implementation: 'synthesized' })).success).toBe(false);
  });

  it('rejects fidelity on an unavailable implementation', () => {
    const value = support({ implementation: 'unavailable', fidelity: ['omitted'] });
    expect(supportSchema.safeParse(value).success).toBe(false);
  });

  it('rejects an unknown field', () => {
    expect(supportSchema.safeParse(support({ outcome: 'native' })).success).toBe(false);
  });
});

describe('audience scopes', () => {
  const withScopes = (scopes: unknown): Record<string, unknown> => {
    const file = hostFile();
    const skills = file['skills'] as Record<string, unknown>;
    return {
      ...file,
      skills: {
        ...skills,
        audience: { userOnly: support({ scopes }), agentOnly: support(), both: support() },
      },
    };
  };

  it('accepts a project and a plugin override, each with its own evidence', () => {
    const scopes = { project: support({ fidelity: ['weaker'] }), plugin: support() };
    expect(hostFileSchema.safeParse(withScopes(scopes)).success).toBe(true);
  });

  it('rejects a scope the spec does not name', () => {
    expect(hostFileSchema.safeParse(withScopes({ user: support() })).success).toBe(false);
  });

  it('rejects an override without evidence', () => {
    expect(
      hostFileSchema.safeParse(withScopes({ plugin: support({ evidence: [] }) })).success,
    ).toBe(false);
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

  it('accepts a native moment', () => {
    expect(momentEntrySchema.safeParse(native).success).toBe(true);
  });

  it('rejects a native moment without its event', () => {
    const { nativeEvent: _omit, ...rest } = native;
    expect(momentEntrySchema.safeParse(rest).success).toBe(false);
  });

  it('rejects a moment without evidence', () => {
    expect(momentEntrySchema.safeParse({ ...native, evidence: [] }).success).toBe(false);
  });

  it('rejects a moment that leaves a power unstated', () => {
    const { 'change-output': _omit, ...powers } = OBSERVE_ONLY;
    expect(momentEntrySchema.safeParse({ ...native, powers }).success).toBe(false);
  });

  // Spec section 6.5: a synthesized moment is reported as both late and weaker.
  it('accepts a synthesized moment reported as late and weaker', () => {
    const value = {
      implementation: 'projection',
      synthesis: 'Snapshot comparison at each front-door run.',
      fidelity: ['late', 'weaker'],
      powers: OBSERVE_ONLY,
      evidence: [DOC],
    };
    expect(momentEntrySchema.safeParse(value).success).toBe(true);
  });

  it('rejects a synthesized moment missing weaker', () => {
    const value = {
      implementation: 'projection',
      synthesis: 'Snapshot comparison at each front-door run.',
      fidelity: ['late'],
      powers: OBSERVE_ONLY,
      evidence: [DOC],
    };
    expect(momentEntrySchema.safeParse(value).success).toBe(false);
  });

  it('rejects an unavailable moment that grants a power', () => {
    const value = {
      implementation: 'unavailable',
      fidelity: [],
      powers: OBSERVE_ONLY,
      evidence: [DOC],
    };
    expect(momentEntrySchema.safeParse(value).success).toBe(false);
  });

  it('accepts an unavailable moment that grants nothing', () => {
    const value = {
      implementation: 'unavailable',
      fidelity: [],
      powers: NO_POWERS,
      evidence: [DOC],
    };
    expect(momentEntrySchema.safeParse(value).success).toBe(true);
  });

  // Spec section 6.4: the unsafe case is an "ask" answer that lets the action proceed.
  it('rejects askProceeds on a power other than ask-user', () => {
    const powers = { ...OBSERVE_ONLY, block: { granted: true, askProceeds: true } };
    expect(momentEntrySchema.safeParse({ ...native, powers }).success).toBe(false);
  });

  it('rejects blocksOnHandlerFailure on a power other than block', () => {
    const powers = { ...OBSERVE_ONLY, observe: { granted: true, blocksOnHandlerFailure: true } };
    expect(momentEntrySchema.safeParse({ ...native, powers }).success).toBe(false);
  });

  it('rejects a power whose own evidence list is empty', () => {
    const powers = { ...OBSERVE_ONLY, observe: { granted: true, evidence: [] } };
    expect(momentEntrySchema.safeParse({ ...native, powers }).success).toBe(false);
  });

  it('rejects an unknown moment id in a host file', () => {
    const file = hostFile({ hooks: { moments: { 'before-lunch': native } } });
    expect(hostFileSchema.safeParse(file).success).toBe(false);
  });

  const toolScope = {
    covered: ['Bash'],
    excluded: [],
    outputRewrite: [],
    coversFailedCalls: { Bash: true, apply_patch: false },
  };

  it('accepts per-tool failed-call coverage on the after-tool moment', () => {
    const file = hostFile({
      hooks: { moments: { 'after-tool': { ...native, nativeEvent: 'PostToolUse', toolScope } } },
    });
    expect(hostFileSchema.safeParse(file).success).toBe(true);
  });

  it('rejects failed-call coverage recorded on another moment', () => {
    const file = hostFile({
      hooks: { moments: { 'before-tool': { ...native, nativeEvent: 'PreToolUse', toolScope } } },
    });
    expect(hostFileSchema.safeParse(file).success).toBe(false);
  });

  it('rejects failed-call coverage stated as one flag for the whole scope', () => {
    const file = hostFile({
      hooks: {
        moments: {
          'after-tool': {
            ...native,
            nativeEvent: 'PostToolUse',
            toolScope: { ...toolScope, coversFailedCalls: false },
          },
        },
      },
    });
    expect(hostFileSchema.safeParse(file).success).toBe(false);
  });
});

describe('skill entries', () => {
  const skillsWith = (patch: Record<string, unknown>): Record<string, unknown> => {
    const file = hostFile();
    return { ...file, skills: { ...(file['skills'] as Record<string, unknown>), ...patch } };
  };

  it('accepts a minimal host file', () => {
    expect(hostFileSchema.safeParse(hostFile()).success).toBe(true);
  });

  it('rejects a host id outside the spec host set', () => {
    expect(hostFileSchema.safeParse(hostFile({ host: 'cursor' })).success).toBe(false);
  });

  it('rejects a relocated frontmatter key without a target', () => {
    const frontmatter = { 'disable-model-invocation': { handling: 'relocate', evidence: [DOC] } };
    expect(hostFileSchema.safeParse(skillsWith({ frontmatter })).success).toBe(false);
  });

  it('rejects a target on a key that is not relocated', () => {
    const frontmatter = { model: { handling: 'remove', target: 'elsewhere', evidence: [DOC] } };
    expect(hostFileSchema.safeParse(skillsWith({ frontmatter })).success).toBe(false);
  });

  it('rejects an activation without evidence', () => {
    const activation = [{ trigger: 'implicit', signal: 'shell-read', evidence: [] }];
    expect(hostFileSchema.safeParse(skillsWith({ activation })).success).toBe(false);
  });

  it('rejects an invocation form outside the spec forms', () => {
    const invocationForms = [{ form: '@name', scope: 'plugin', evidence: [DOC] }];
    expect(hostFileSchema.safeParse(skillsWith({ invocationForms })).success).toBe(false);
  });

  it('rejects a limit without a positive whole amount', () => {
    const limits = [
      { subject: 'explicit-load-body', amount: 0, unit: 'bytes', appliesTo: 'x', evidence: [DOC] },
    ];
    expect(hostFileSchema.safeParse(skillsWith({ limits })).success).toBe(false);
  });
});
