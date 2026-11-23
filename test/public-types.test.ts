/**
 * Type-level tests for the public outcome and skill-audience types, imported from the package entry
 * point as a consumer would. `check:typecheck` compiles this file, so each `@ts-expect-error` fails
 * the check if the invalid value it marks ever becomes assignable.
 *
 * @see ../docs/specs/unified-model.md section 4 — Implementation table (native, projection,
 *   unavailable), and the rule that `unavailable` is always reported with `[omitted]` and `omitted`
 *   appears only with `unavailable`
 * @see ../docs/specs/unified-model.md section 5.1 — `audience-fallback` is meaningful only with
 *   `audience: agent`
 */

import { describe, expectTypeOf, it } from 'vitest';

import type {
  FeatureOutcome,
  FidelityOutcome,
  Implementation,
  SkillAudienceDeclaration,
} from '../src/index.js';

const base = { feature: 'audience', subject: 'deploy', host: 'codex', findings: [] } as const;

describe('Implementation', () => {
  it('is exactly the three values of the §4 Implementation table', () => {
    expectTypeOf<Implementation>().toEqualTypeOf<'native' | 'projection' | 'unavailable'>();
  });
});

describe('FeatureOutcome', () => {
  it('accepts the combinations §4 allows', () => {
    const omitted: FeatureOutcome = {
      ...base,
      implementation: 'unavailable',
      fidelity: ['omitted'],
    };
    const faithful: FeatureOutcome = { ...base, implementation: 'native', fidelity: [] };
    const widened: FeatureOutcome = { ...base, implementation: 'native', fidelity: ['widened'] };
    const synthesized: FeatureOutcome = {
      ...base,
      implementation: 'projection',
      fidelity: ['late', 'weaker'],
    };
    expectTypeOf([omitted, faithful, widened, synthesized]).toEqualTypeOf<FeatureOutcome[]>();
  });

  it('rejects an unavailable feature without the [omitted] fidelity list', () => {
    // @ts-expect-error §4: `unavailable` is always reported with the fidelity list `[omitted]`.
    const empty: FeatureOutcome = { ...base, implementation: 'unavailable', fidelity: [] };
    const extra: FeatureOutcome = {
      ...base,
      implementation: 'unavailable',
      // @ts-expect-error §4: `unavailable` carries exactly `[omitted]`, nothing more.
      fidelity: ['omitted', 'weaker'],
    };
    expectTypeOf([empty, extra]).toEqualTypeOf<FeatureOutcome[]>();
  });

  it('rejects omitted on a native or projection implementation', () => {
    // @ts-expect-error §4: `native` never carries `omitted`.
    const native: FeatureOutcome = { ...base, implementation: 'native', fidelity: ['omitted'] };
    const projection: FeatureOutcome = {
      ...base,
      implementation: 'projection',
      // @ts-expect-error §4: `projection` never carries `omitted`.
      fidelity: ['weaker', 'omitted'],
    };
    expectTypeOf([native, projection]).toEqualTypeOf<FeatureOutcome[]>();
  });

  it('keeps every fidelity outcome available to some implementation', () => {
    type Reportable = FeatureOutcome['fidelity'][number];
    expectTypeOf<Reportable>().toEqualTypeOf<FidelityOutcome>();
  });
});

describe('SkillAudienceDeclaration', () => {
  it('accepts a fallback only on the agent audience', () => {
    const agent: SkillAudienceDeclaration = { audience: 'agent', fallback: 'widen' };
    const user: SkillAudienceDeclaration = { audience: 'user' };
    expectTypeOf([agent, user]).toEqualTypeOf<SkillAudienceDeclaration[]>();
  });

  it('rejects a fallback on a non-agent audience, and an agent audience without one', () => {
    // @ts-expect-error §5.1: `audience-fallback` is meaningful only with `audience: agent`.
    const user: SkillAudienceDeclaration = { audience: 'user', fallback: 'omit' };
    // @ts-expect-error A declaration has its defaults applied, so an agent audience has a fallback.
    const agent: SkillAudienceDeclaration = { audience: 'agent' };
    expectTypeOf([user, agent]).toEqualTypeOf<SkillAudienceDeclaration[]>();
  });
});
