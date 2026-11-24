/**
 * Tests for the capability grid's data files and the lookup transforms read them through.
 *
 * The data cases pin facts that the evaluation records, host documentation and host source
 * establish. The lookup cases pin the evidence gate (native mappings default on while unverified,
 * projections only once verified, nothing that requires the author's choice), the scope rule, the
 * readings of `unknown` safety facts and per-tool failed-call matching.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 4, 5, 6, 7 and 8
 * @see ../../docs/capability-grid.md
 * @see https://learn.chatgpt.com/docs/hooks.md
 * @see https://learn.chatgpt.com/docs/build-skills.md
 * @see https://code.claude.com/docs/en/hooks.md
 * @see https://code.claude.com/docs/en/skills.md
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  askProceeds,
  assembleGrid,
  blocksOnHandlerFailureByDefault,
  dynamicContextSupport,
  failedCallCoverage,
  failureBlockingSetting,
  frontmatterHandling,
  loadCapabilityGrid,
  momentSupport,
  powerSupport,
  skillSupport,
  targetGap,
  toolCoverage,
} from './lookup.js';
import { HOST_IDS, hostFileSchema, MOMENT_IDS, POWER_IDS, targetsFileSchema } from './schema.js';
import type { Evidence, Grid, HostId, MomentEntry, Support } from './schema.js';

const FILES = Object.fromEntries(
  HOST_IDS.map((host) => [
    host,
    JSON.parse(readFileSync(new URL(`./data/${host}.json`, import.meta.url), 'utf8')) as unknown,
  ]),
) as Record<HostId, unknown>;

const TARGETS_FILE = JSON.parse(
  readFileSync(new URL('./data/targets.json', import.meta.url), 'utf8'),
) as unknown;

const DOC: Evidence = { kind: 'documentation', ref: 'https://example.com', date: '2026-11-23' };

function evaluation(result: 'pass' | 'fail' | 'conclusive' | 'inconclusive'): Evidence {
  return {
    kind: 'evaluation',
    ref: 'evals/manifests/3.json',
    hostVersion: '1.0.0',
    model: 'example-model-1',
    n: 10,
    result,
    date: '2026-11-23',
  };
}

/** A writable copy of the shipped grid, changed by `edit`, for cases no shipped data covers. */
function editedGrid(edit: (grid: Grid) => void): Grid {
  const grid = structuredClone(loadCapabilityGrid());
  edit(grid);
  return grid;
}

/** A grid whose Chat conditional-read statement is a projection with the given evidence. */
function chatProjection(evidence: Evidence[], extra: Partial<Support> = {}): Grid {
  return editedGrid((grid) => {
    grid.hosts['claude-ai-chat'].skills.conditionalRead = {
      implementation: 'projection',
      fidelity: [],
      mechanism: 'A table of conditional reads.',
      evidence,
      ...extra,
    };
  });
}

/** Every evaluation cited anywhere in a value. */
function evaluationsIn(value: unknown): Extract<Evidence, { kind: 'evaluation' }>[] {
  if (Array.isArray(value)) {
    return value.flatMap(evaluationsIn);
  }
  if (typeof value === 'object' && value !== null) {
    const own = (value as { kind?: unknown }).kind === 'evaluation' ? [value] : [];
    return [
      ...(own as Extract<Evidence, { kind: 'evaluation' }>[]),
      ...Object.values(value).flatMap(evaluationsIn),
    ];
  }
  return [];
}

describe('data files', () => {
  it.each(HOST_IDS)('%s validates against the host file schema', (host) => {
    const result = hostFileSchema.safeParse(FILES[host]);
    expect(result.error?.issues).toBeUndefined();
    expect(result.data?.host).toBe(host);
  });

  it('assemble into a grid covering every host', () => {
    expect(Object.keys(loadCapabilityGrid().hosts).sort()).toEqual([...HOST_IDS].sort());
  });

  it('refuses a file filed under a host it does not describe', () => {
    expect(() => assembleGrid({ ...FILES, codex: FILES['claude-code'] }, TARGETS_FILE)).toThrow(
      /describes claude-code/,
    );
  });

  // The embedded module is generated from these files; the shipped grid must equal them.
  it('ship the same data the files hold', () => {
    expect(loadCapabilityGrid()).toEqual(assembleGrid(FILES, TARGETS_FILE));
  });
});

describe('loadCapabilityGrid', () => {
  // One reader cannot change what another reads.
  it('returns the same frozen grid each time', () => {
    const grid = loadCapabilityGrid();
    expect(loadCapabilityGrid()).toBe(grid);
    expect(Object.isFrozen(grid)).toBe(true);
    expect(Object.isFrozen(grid.hosts.codex.skills.audience.userOnly.evidence[0])).toBe(true);
    expect(() => {
      (grid.hosts.codex.skills.conditionalRead as { mechanism: string }).mechanism = 'changed';
    }).toThrow(TypeError);
  });
});

describe('seeded facts', () => {
  const grid = loadCapabilityGrid();

  // Results hold per host version and model.
  it('names the model on every evaluation: gpt-6.1-sol on Codex, claude-sonnet-5-5 on Claude Code', () => {
    const codex = evaluationsIn(grid.hosts.codex);
    const claudeCode = evaluationsIn(grid.hosts['claude-code']);
    expect(codex.length).toBeGreaterThan(0);
    expect(claudeCode.length).toBeGreaterThan(0);
    expect(new Set(codex.map((e) => e.model))).toEqual(new Set(['gpt-6.1-sol']));
    expect(new Set(claudeCode.map((e) => e.model))).toEqual(new Set(['claude-sonnet-5-5']));
  });

  it('Codex implicit activation is a shell read verified on 0.171.0 with n=10', () => {
    const implicit = grid.hosts.codex.skills.activation.find((a) => a.trigger === 'implicit');
    expect(implicit?.signal).toBe('shell-read');
    expect(implicit?.evidence).toContainEqual(
      expect.objectContaining({
        kind: 'evaluation',
        ref: 'evals/manifests/13.json',
        arm: 'implicit',
        hostVersion: '0.171.0',
        n: 10,
        result: 'pass',
      }),
    );
  });

  it('Codex explicit invocation is a prompt form seen only at UserPromptSubmit, n=5', () => {
    const explicit = grid.hosts.codex.skills.activation.find(
      (a) => a.trigger === 'explicit' && a.signal === 'prompt-form',
    );
    expect(explicit?.evidence).toContainEqual(
      expect.objectContaining({ kind: 'evaluation', arm: 'explicit', n: 5, result: 'pass' }),
    );
  });

  // A structured selection sends an empty prompt, so no hook sees it.
  it('Codex records a structured explicit selection as leaving no signal, from source', () => {
    const none = grid.hosts.codex.skills.activation.find(
      (a) => a.trigger === 'explicit' && a.signal === 'none',
    );
    expect(none?.evidence.length).toBeGreaterThan(0);
    expect(none?.evidence.every((e) => e.kind === 'source')).toBe(true);
    expect(none?.detail).toContain('empty prompt');
  });

  // The evaluation 13 compaction arm tested SessionStart, which sits on session-start.
  it('Codex after-compaction activation cites source only', () => {
    const after = grid.hosts.codex.skills.activation.find((a) => a.trigger === 'after-compaction');
    expect(after?.signal).toBe('none');
    expect(after?.evidence.every((e) => e.kind === 'source')).toBe(true);
  });

  // Codex qualifies a plugin skill by its namespace.
  it('Codex names plugin skills $plugin:name, from source and evaluation 1', () => {
    const forms = grid.hosts.codex.skills.invocationForms;
    const plugin = forms.filter((f) => f.scope === 'plugin');
    expect(plugin.map((f) => f.form)).toEqual(['$plugin:name']);
    expect(plugin[0]?.evidence.some((e) => e.kind === 'source')).toBe(true);
    expect(plugin[0]?.evidence).toContainEqual(
      expect.objectContaining({ arm: 'plugin-explicit', n: 3, result: 'pass' }),
    );
    expect(forms.find((f) => f.scope === 'project')?.form).toBe('$name');
  });

  it('Codex keeps hook-supplied context across one automatic compaction (evaluation 13 control)', () => {
    const retention = grid.hosts.codex.skills.retention.find((r) => r.subject === 'hook-context');
    expect(retention).toMatchObject({ outcome: 'kept', scope: 'project' });
    expect(retention?.evidence).toEqual([
      expect.objectContaining({ arm: 'compaction-nohook', n: 4, result: 'conclusive' }),
    ]);
  });

  it('Codex caps a plugin skill body at 8,000 bytes on explicit load, from source only', () => {
    const cap = grid.hosts.codex.skills.limits.find((l) => l.subject === 'explicit-load-body');
    expect(cap).toMatchObject({ amount: 8000, unit: 'bytes', scope: 'plugin' });
    expect(cap?.evidence.every((e) => e.kind === 'source')).toBe(true);
  });

  // Spec section 5.4: retention after compaction has a per-skill prefix and a combined budget.
  it('Claude Code records its compaction caps as retention: 5,000 per skill, 25,000 in all', () => {
    const { retention, limits } = grid.hosts['claude-code'].skills;
    expect(retention).toContainEqual(
      expect.objectContaining({ outcome: 'truncated', amount: 5000, unit: 'tokens' }),
    );
    expect(retention).toContainEqual(
      expect.objectContaining({ outcome: 'dropped', amount: 25000, unit: 'tokens' }),
    );
    expect(limits).toEqual([]);
  });

  it('Claude Code keeps dynamic-context output across automatic compaction (evaluation 2)', () => {
    const kept = grid.hosts['claude-code'].skills.retention.find((r) => r.outcome === 'kept');
    expect(kept?.evidence).toEqual([
      expect.objectContaining({ arm: 'auto', n: 3, result: 'conclusive' }),
    ]);
  });

  // Evaluation 2's automatic-compaction arm kept the output in 3 of 3 trials.
  it('Claude Code dynamic context survives automatic compaction 3/3 (evaluation 2)', () => {
    const native = grid.hosts['claude-code'].skills.dynamicContext.native;
    expect(native?.evidence).toContainEqual(
      expect.objectContaining({ kind: 'evaluation', arm: 'auto', n: 3, result: 'conclusive' }),
    );
  });

  it('every moment of Claude.ai Chat is unavailable, because chat ignores plugin hooks', () => {
    for (const moment of MOMENT_IDS) {
      expect(momentSupport(grid, 'claude-ai-chat', moment)).toMatchObject({
        implementation: 'unavailable',
        fidelity: ['omitted'],
        enabledByDefault: false,
      });
      for (const power of POWER_IDS) {
        expect(powerSupport(grid, 'claude-ai-chat', moment, power)?.granted).toBe(false);
      }
    }
  });

  // Spec section 4: unavailable is always [omitted].
  it('reports every unavailable skill feature with [omitted]', () => {
    for (const host of HOST_IDS) {
      const { audience, conditionalRead } = grid.hosts[host].skills;
      for (const support of [
        audience.userOnly,
        audience.agentOnly,
        audience.both,
        conditionalRead,
      ]) {
        if (support.implementation === 'unavailable') {
          expect(support.fidelity).toEqual(['omitted']);
        }
      }
    }
  });

  // The Cowork page describes typing a task, and `/plugin-name:command` for commands.
  it('describes the Cowork both-audience mechanism in Cowork terms', () => {
    const both = grid.hosts['claude-ai-cowork'].skills.audience.both;
    expect(both.mechanism).toContain('/plugin-name:command');
    expect(both.mechanism).not.toBe(grid.hosts['claude-ai-chat'].skills.audience.both.mechanism);
  });

  // Documentation evidence is the host's own page.
  it('cites the host page, not the open standard, for conditional read', () => {
    for (const host of ['codex', 'claude-ai-chat', 'claude-ai-cowork'] as const) {
      const refs = grid.hosts[host].skills.conditionalRead.evidence.map((e) => e.ref);
      expect(refs.some((ref) => ref.includes('agentskills.io'))).toBe(false);
    }
  });
});

describe('skillSupport', () => {
  const grid = loadCapabilityGrid();

  // Spec section 3: a mapping documented as native defaults on, unverified.
  it('reports a documented native mapping as enabled by default and unverified', () => {
    expect(skillSupport(grid, 'claude-code', 'userOnly')).toMatchObject({
      verified: false,
      enabledByDefault: true,
    });
  });

  // The native arm of evaluation 4 did not test that users cannot invoke the skill.
  it('leaves Claude Code agent-only unverified', () => {
    expect(skillSupport(grid, 'claude-code', 'agentOnly').verified).toBe(false);
  });

  // The general statement is more optimistic than the project override.
  it('refuses to answer for a feature that differs by scope without a scope', () => {
    expect(() => skillSupport(grid, 'codex', 'userOnly')).toThrow(/differs by scope/);
  });

  // Evaluation 1 treatment arm failed for a project skill. A failing evaluation is live evidence
  // against a native mapping, so it is off by default there and names the evaluation.
  it('selects the project override for a Codex user-only skill: weaker, failed, off by default', () => {
    const answer = skillSupport(grid, 'codex', 'userOnly', 'project');
    expect(answer.support.fidelity).toEqual(['weaker']);
    expect(answer.verified).toBe(false);
    expect(answer.enabledByDefault).toBe(false);
    expect(answer.failedEvaluations).toEqual([
      expect.objectContaining({ ref: 'evals/manifests/1.json', arm: 'treatment', result: 'fail' }),
    ]);
  });

  it('reports no failed evaluations for a statement with none', () => {
    expect(skillSupport(grid, 'codex', 'userOnly', 'plugin').failedEvaluations).toEqual([]);
  });

  // Evaluation 1 plugin arms: control 10/10, treatment 0/10 loaded and attempted, explicit 3/3.
  it('selects the plugin override for a Codex user-only skill: full fidelity, verified', () => {
    const answer = skillSupport(grid, 'codex', 'userOnly', 'plugin');
    expect(answer.support.mechanism).toContain('outside the project');
    expect(answer.support.fidelity).toEqual([]);
    expect(answer).toMatchObject({ verified: true, enabledByDefault: true });
    expect(answer.support.evidence).toContainEqual(
      expect.objectContaining({ arm: 'plugin-treatment', n: 10, result: 'pass' }),
    );
  });

  it('answers a feature with no overrides without a scope', () => {
    expect(skillSupport(grid, 'codex', 'both').support.implementation).toBe('native');
  });

  it('never returns the scope map inside the answer', () => {
    expect(skillSupport(grid, 'codex', 'userOnly', 'plugin').support).not.toHaveProperty('scopes');
  });

  // Spec sections 3 and 8: a projection is on by default only after its evaluation passes.
  it('enables the conditional-read projection on Claude Code, verified by evaluation 4', () => {
    expect(skillSupport(grid, 'claude-code', 'conditionalRead')).toMatchObject({
      verified: true,
      enabledByDefault: true,
    });
  });

  it('keeps an unevaluated projection off by default', () => {
    expect(skillSupport(grid, 'codex', 'conditionalRead')).toMatchObject({
      verified: false,
      enabledByDefault: false,
    });
  });

  it('never enables an unavailable feature', () => {
    expect(skillSupport(grid, 'claude-ai-chat', 'userOnly')).toMatchObject({
      verified: false,
      enabledByDefault: false,
    });
  });

  describe('the evidence gate on a native mapping', () => {
    /** Claude Code's user-only statement, native, with the given evidence. */
    const native = (evidence: Evidence[]) =>
      skillSupport(
        editedGrid((g) => {
          g.hosts['claude-code'].skills.audience.userOnly.evidence = evidence;
        }),
        'claude-code',
        'userOnly',
      );

    it('enables documentation alone, unverified', () => {
      expect(native([DOC])).toMatchObject({ verified: false, enabledByDefault: true });
    });

    it('enables an inconclusive evaluation, which neither verifies nor refutes', () => {
      expect(native([DOC, evaluation('inconclusive')])).toMatchObject({
        verified: false,
        enabledByDefault: true,
        failedEvaluations: [],
      });
    });

    it('turns the default off for a failing evaluation, and lists it', () => {
      expect(native([DOC, evaluation('fail')])).toMatchObject({
        verified: false,
        enabledByDefault: false,
        failedEvaluations: [evaluation('fail')],
      });
    });

    // A verification holds until a re-run fails.
    it('turns the default off when a re-run fails beside an earlier pass', () => {
      expect(native([evaluation('pass'), evaluation('fail')])).toMatchObject({
        verified: false,
        enabledByDefault: false,
      });
    });
  });

  describe('the evidence gate on a projection', () => {
    const enabled = (evidence: Evidence[]): boolean =>
      skillSupport(chatProjection(evidence), 'claude-ai-chat', 'conditionalRead').enabledByDefault;

    it('keeps documentation alone off', () => {
      expect(enabled([DOC])).toBe(false);
    });

    it('enables a passing evaluation', () => {
      expect(enabled([DOC, evaluation('pass')])).toBe(true);
    });

    it('enables a conclusive characterisation', () => {
      expect(enabled([evaluation('conclusive')])).toBe(true);
    });

    it('keeps an inconclusive evaluation off', () => {
      expect(enabled([evaluation('inconclusive')])).toBe(false);
    });

    it('keeps a failing evaluation off', () => {
      expect(enabled([evaluation('fail')])).toBe(false);
    });

    it('keeps a pass beside a fail off', () => {
      expect(enabled([evaluation('pass'), evaluation('fail')])).toBe(false);
    });

    // Spec section 5.4: evidence never substitutes for the author's choice.
    it('keeps a verified projection off when it requires the author choice', () => {
      const answer = skillSupport(
        chatProjection([evaluation('pass')], { requiresAuthorChoice: true }),
        'claude-ai-chat',
        'conditionalRead',
      );
      expect(answer).toMatchObject({ verified: true, enabledByDefault: false });
    });
  });
});

// Hook-based and body-rewrite dynamic context are separate statements on Codex.
describe('dynamicContextSupport', () => {
  const grid = loadCapabilityGrid();

  it('records the Codex hook projection as verified for project skills but off by default', () => {
    expect(dynamicContextSupport(grid, 'codex', 'hook', 'project')).toMatchObject({
      verified: true,
      enabledByDefault: false,
      support: { implementation: 'projection', requiresAuthorChoice: true },
    });
  });

  // Evaluation 13 ran with project skills only.
  it('leaves the Codex hook projection unverified for plugin skills', () => {
    expect(dynamicContextSupport(grid, 'codex', 'hook', 'plugin')).toMatchObject({
      verified: false,
      enabledByDefault: false,
    });
  });

  it('requires a scope for the Codex hook projection', () => {
    expect(() => dynamicContextSupport(grid, 'codex', 'hook')).toThrow(/differs by scope/);
  });

  it('records the Codex body rewrite as its own unevaluated projection', () => {
    expect(dynamicContextSupport(grid, 'codex', 'bodyRewrite')).toMatchObject({
      verified: false,
      enabledByDefault: false,
      support: { implementation: 'projection' },
    });
  });

  it('enables the native form on Claude Code', () => {
    expect(dynamicContextSupport(grid, 'claude-code', 'native')?.enabledByDefault).toBe(true);
  });

  it('reports a mechanism the grid does not record for a host as undefined', () => {
    expect(dynamicContextSupport(grid, 'claude-ai-chat', 'hook')).toBeUndefined();
  });
});

// Every key gets an answer where the host's rule for unlisted keys is known.
describe('frontmatterHandling', () => {
  const grid = loadCapabilityGrid();

  it('removes a key Claude.ai does not accept, by the rule for unlisted keys', () => {
    expect(frontmatterHandling(grid, 'claude-ai-chat', 'when_to_use')).toMatchObject({
      handling: 'remove',
      basis: 'unlisted',
    });
  });

  it('keeps a key the Claude.ai upload accepts', () => {
    expect(frontmatterHandling(grid, 'claude-ai-chat', 'name')).toMatchObject({
      handling: 'emit',
      basis: 'listed',
    });
  });

  // Claude Code: "Claude Code ignores a field it doesn't recognize without reporting an error."
  it('emits an unlisted key on Claude Code', () => {
    expect(frontmatterHandling(grid, 'claude-code', 'x-team-owner')).toMatchObject({
      handling: 'emit',
      basis: 'unlisted',
    });
  });

  it('lists every key of the Claude Code frontmatter reference as emitted', () => {
    // https://code.claude.com/docs/en/skills.md#frontmatter-reference
    for (const key of [
      'name',
      'description',
      'when_to_use',
      'argument-hint',
      'arguments',
      'disable-model-invocation',
      'user-invocable',
      'allowed-tools',
      'disallowed-tools',
      'model',
      'effort',
      'context',
      'agent',
      'background',
      'hooks',
      'paths',
      'shell',
      'metadata',
      'license',
      'compatibility',
    ]) {
      expect(frontmatterHandling(grid, 'claude-code', key), key).toMatchObject({
        handling: 'emit',
        basis: 'listed',
      });
    }
  });

  it('relocates disable-model-invocation on Codex', () => {
    expect(frontmatterHandling(grid, 'codex', 'disable-model-invocation')).toMatchObject({
      handling: 'relocate',
      basis: 'listed',
    });
  });

  // Codex deserializes `name`, `description` and `metadata` and skips every other key.
  it('emits the keys Codex reads, as listed keys', () => {
    for (const key of ['name', 'description', 'metadata']) {
      expect(frontmatterHandling(grid, 'codex', key), key).toMatchObject({
        handling: 'emit',
        basis: 'listed',
      });
    }
  });

  it('emits a key Codex does not read, by the rule for unlisted keys', () => {
    expect(frontmatterHandling(grid, 'codex', 'paths')).toMatchObject({
      handling: 'emit',
      basis: 'unlisted',
    });
  });

  it('gives no answer for an unlisted key where the rule for unlisted keys is not established', () => {
    const unestablished = editedGrid((g) => {
      delete g.hosts.codex.skills.frontmatter.unlisted;
    });
    expect(frontmatterHandling(unestablished, 'codex', 'paths')).toBeUndefined();
  });

  it('does not treat inherited object properties as listed keys', () => {
    expect(frontmatterHandling(grid, 'codex', 'toString')).toMatchObject({ basis: 'unlisted' });
    const unestablished = editedGrid((g) => {
      delete g.hosts.codex.skills.frontmatter.unlisted;
    });
    expect(frontmatterHandling(unestablished, 'codex', 'toString')).toBeUndefined();
  });

  it('selects a per-scope override and requires the scope', () => {
    const scoped = editedGrid((g) => {
      g.hosts['claude-ai-chat'].skills.frontmatter.keys['model'] = {
        handling: 'remove',
        evidence: [DOC],
        scopes: { plugin: { handling: 'emit', evidence: [DOC] } },
      };
    });
    expect(frontmatterHandling(scoped, 'claude-ai-chat', 'model', 'plugin')?.handling).toBe('emit');
    expect(frontmatterHandling(scoped, 'claude-ai-chat', 'model', 'project')?.handling).toBe(
      'remove',
    );
    expect(() => frontmatterHandling(scoped, 'claude-ai-chat', 'model')).toThrow(
      /differs by scope/,
    );
  });
});

describe('momentSupport and powerSupport', () => {
  const grid = loadCapabilityGrid();

  it('reports an unrecorded moment as undefined rather than unavailable', () => {
    expect(momentSupport(grid, 'claude-ai-cowork', 'before-tool')).toBeUndefined();
    expect(powerSupport(grid, 'claude-ai-cowork', 'before-tool', 'block')).toBeUndefined();
  });

  it('enables a native moment by default', () => {
    expect(momentSupport(grid, 'codex', 'before-tool')?.enabledByDefault).toBe(true);
  });

  // Spec section 7: a synthesized moment is under the evaluation gate.
  it('enables a synthesized moment only once verified', () => {
    const synthesized = (evidence: Evidence[]): MomentEntry => ({
      implementation: 'projection',
      synthesis: 'Snapshot comparison at each front-door run.',
      fidelity: ['late', 'weaker'],
      powers: {
        observe: { granted: true },
        'add-context': { granted: false },
        block: { granted: false },
        'change-input': { granted: false },
        'ask-user': { granted: false, askProceeds: 'unknown' },
        'change-output': { granted: false },
      },
      evidence,
    });
    const withMoment = (evidence: Evidence[]): Grid =>
      editedGrid((g) => {
        g.hosts.codex.hooks.moments['file-changed'] = synthesized(evidence);
      });
    expect(momentSupport(withMoment([DOC]), 'codex', 'file-changed')?.enabledByDefault).toBe(false);
    expect(
      momentSupport(withMoment([evaluation('pass')]), 'codex', 'file-changed')?.enabledByDefault,
    ).toBe(true);
  });

  it('turns a native moment off by default when an evaluation of it failed', () => {
    const failed = editedGrid((g) => {
      g.hosts.codex.hooks.moments['before-tool']?.evidence.push(evaluation('fail'));
    });
    expect(momentSupport(failed, 'codex', 'before-tool')).toMatchObject({
      verified: false,
      enabledByDefault: false,
      failedEvaluations: [evaluation('fail')],
    });
  });

  // A conclusive characterisation verifies only the statement it is attached to.
  describe('evidence a power inherits from its moment', () => {
    const withMomentEvidence = (result: 'pass' | 'conclusive' | 'fail'): Grid =>
      editedGrid((g) => {
        const moment = g.hosts.codex.hooks.moments['before-tool'];
        if (moment === undefined) throw new Error('no before-tool moment');
        moment.evidence = [DOC, evaluation(result)];
        delete moment.powers.observe.evidence;
      });

    it('is not verified by a conclusive characterisation of the moment', () => {
      const grid = withMomentEvidence('conclusive');
      expect(momentSupport(grid, 'codex', 'before-tool')?.verified).toBe(true);
      expect(powerSupport(grid, 'codex', 'before-tool', 'observe')).toMatchObject({
        evidence: [DOC, evaluation('conclusive')],
        verified: false,
      });
    });

    it('is verified by a passing evaluation of the moment', () => {
      expect(
        powerSupport(withMomentEvidence('pass'), 'codex', 'before-tool', 'observe')?.verified,
      ).toBe(true);
    });

    it('is refuted by a failing evaluation of the moment', () => {
      expect(
        powerSupport(withMomentEvidence('fail'), 'codex', 'before-tool', 'observe')?.verified,
      ).toBe(false);
    });

    it('is verified by a conclusive characterisation the power cites itself', () => {
      const grid = editedGrid((g) => {
        const moment = g.hosts.codex.hooks.moments['before-tool'];
        if (moment === undefined) throw new Error('no before-tool moment');
        moment.powers.observe.evidence = [evaluation('conclusive')];
      });
      expect(powerSupport(grid, 'codex', 'before-tool', 'observe')?.verified).toBe(true);
    });
  });

  // Codex documentation: an "ask" answer from PreToolUse fails the hook and the call continues.
  it('records that an ask answer before a Codex tool call lets the call proceed', () => {
    const ask = powerSupport(grid, 'codex', 'before-tool', 'ask-user');
    expect(ask).toMatchObject({ granted: false, askProceeds: true });
    expect(ask && askProceeds(ask)).toBe(true);
  });

  // The cited sentence is about managed hooks with cloud orchestration.
  it('records that a failing Codex before-tool hook does not block, citing the right section', () => {
    const block = powerSupport(grid, 'codex', 'before-tool', 'block');
    expect(block).toMatchObject({ granted: true, blocksOnHandlerFailure: false });
    expect(block?.evidence.map((e) => e.ref)).toContain(
      'https://learn.chatgpt.com/docs/hooks.md#hooks-with-cloud-orchestration',
    );
  });

  it('states blocksOnHandlerFailure wherever any host grants block', () => {
    for (const host of HOST_IDS) {
      for (const moment of MOMENT_IDS) {
        const block = powerSupport(grid, host, moment, 'block');
        if (block?.granted === true) {
          expect(block.blocksOnHandlerFailure, `${host} ${moment}`).toBeDefined();
        }
      }
    }
  });

  it('marks Codex blocks it has no failure rule for as unknown', () => {
    expect(powerSupport(grid, 'codex', 'stop', 'block')?.blocksOnHandlerFailure).toBe('unknown');
  });

  // Claude Code: a failing hook does not block by default; `onFailure: "block"` from 2.1.295.
  it('records the Claude Code default and the per-hook setting that changes it', () => {
    for (const moment of ['before-tool', 'prompt-submit', 'before-compaction'] as const) {
      expect(powerSupport(grid, 'claude-code', moment, 'block')).toMatchObject({
        blocksOnHandlerFailure: false,
        failureBlockingSetting: { setting: 'onFailure: "block"', minHostVersion: '2.1.295' },
      });
    }
  });

  it('records no failure-blocking setting where Claude Code ignores it', () => {
    const stop = powerSupport(grid, 'claude-code', 'stop', 'block');
    expect(stop?.blocksOnHandlerFailure).toBe(false);
    expect(stop?.failureBlockingSetting).toBeUndefined();
  });

  it('inherits the moment evidence for a power that cites none', () => {
    const power = powerSupport(grid, 'codex', 'before-tool', 'observe');
    expect(power?.evidence).toEqual(grid.hosts.codex.hooks.moments['before-tool']?.evidence);
    expect(power?.verified).toBe(false);
  });

  it('uses the power evidence when it cites its own: Codex PostToolUse context, evaluation 13', () => {
    expect(powerSupport(grid, 'codex', 'after-tool', 'add-context')).toMatchObject({
      granted: true,
      verified: true,
    });
    expect(momentSupport(grid, 'codex', 'after-tool')?.verified).toBe(false);
  });

  // The evaluation 13 no-hook control attributes the compaction arm's pass to the compaction
  // summary, so that arm does not verify context added at SessionStart.
  it('does not verify Codex SessionStart context by the compaction arm', () => {
    const power = powerSupport(grid, 'codex', 'session-start', 'add-context');
    expect(power?.granted).toBe(true);
    expect(power?.verified).toBe(false);
    expect(evaluationsIn(power?.evidence)).toEqual([]);
  });
});

describe('safety-fact readings', () => {
  // Unknown is read as the unsafe answer.
  it('reads an unknown blocksOnHandlerFailure as does not block', () => {
    expect(
      blocksOnHandlerFailureByDefault({ granted: true, blocksOnHandlerFailure: 'unknown' }),
    ).toBe(false);
    expect(blocksOnHandlerFailureByDefault({ granted: true, blocksOnHandlerFailure: false })).toBe(
      false,
    );
    expect(blocksOnHandlerFailureByDefault({ granted: true, blocksOnHandlerFailure: true })).toBe(
      true,
    );
  });

  it('reads an unknown askProceeds as proceeds', () => {
    expect(askProceeds({ granted: true, askProceeds: 'unknown' })).toBe(true);
    expect(askProceeds({ granted: true, askProceeds: true })).toBe(true);
    expect(askProceeds({ granted: true, askProceeds: false })).toBe(false);
  });
});

// Failed-call coverage is per tool entry, matched by exact name or pattern.
describe('failedCallCoverage', () => {
  const grid = loadCapabilityGrid();

  // Evaluation 11: only a failed shell call reaches PostToolUse on Codex 0.171.0.
  it('delivers a failed Codex shell call, verified by evaluation 11', () => {
    expect(failedCallCoverage(grid, 'codex', 'Bash')).toMatchObject({
      coversFailedCalls: true,
      delivered: true,
      verified: true,
    });
  });

  it('does not deliver a failed apply_patch or MCP call, verified by evaluation 11', () => {
    for (const tool of ['apply_patch', 'mcp__fs__read_file']) {
      expect(failedCallCoverage(grid, 'codex', tool)).toMatchObject({
        coversFailedCalls: false,
        delivered: false,
        verified: true,
      });
    }
  });

  it('reads the documented spawn_agent tool, by name or alias, as unknown and not delivered', () => {
    for (const tool of ['spawn_agent', 'Agent']) {
      expect(failedCallCoverage(grid, 'codex', tool)).toMatchObject({
        coversFailedCalls: 'unknown',
        delivered: false,
        verified: false,
      });
    }
  });

  // The documentation matches apply_patch as Edit or Write too.
  it('applies the evaluated apply_patch result to its aliases', () => {
    for (const tool of ['Edit', 'Write']) {
      expect(failedCallCoverage(grid, 'codex', tool)).toMatchObject({
        coversFailedCalls: false,
        verified: true,
      });
    }
  });

  it('gives no answer for a local tool the documentation does not name', () => {
    expect(failedCallCoverage(grid, 'codex', 'update_plan')).toBeUndefined();
  });

  it('never delivers an excluded tool', () => {
    expect(failedCallCoverage(grid, 'codex', 'WebSearch')).toMatchObject({
      coversFailedCalls: false,
      delivered: false,
    });
  });

  // Evaluation 11: a failed webrun call reached PreToolUse only.
  it('reads the observed webrun result: a failed call is not delivered, verified', () => {
    const moments = grid.hosts.codex.hooks.moments;
    for (const moment of ['before-tool', 'after-tool'] as const) {
      const scope = moments[moment]?.toolScope;
      expect(scope?.observed?.map((entry) => entry.tool)).toContain('webrun');
      expect(scope?.covered.some((entry) => entry.tool === 'webrun')).toBe(false);
    }
    expect(failedCallCoverage(grid, 'codex', 'webrun')).toMatchObject({
      coversFailedCalls: false,
      delivered: false,
      verified: true,
    });
  });

  it('matches a pattern entry for any tool name on Claude Code, which never delivers failures', () => {
    for (const tool of ['Read', 'mcp__fs__read_file']) {
      expect(failedCallCoverage(grid, 'claude-code', tool)).toMatchObject({
        coversFailedCalls: false,
        delivered: false,
      });
    }
  });

  it('prefers an entry naming the tool over a pattern listed before it', () => {
    const named = editedGrid((g) => {
      const scope = g.hosts['claude-code'].hooks.moments['after-tool']?.toolScope;
      if (scope === undefined) {
        throw new Error('fixture: Claude Code after-tool has a tool scope');
      }
      scope.covered = [
        { pattern: '.*', coversFailedCalls: false },
        { tool: 'Bash', coversFailedCalls: true, evidence: [evaluation('pass')] },
      ];
    });
    expect(failedCallCoverage(named, 'claude-code', 'Bash')).toMatchObject({
      coversFailedCalls: true,
      verified: true,
    });
    expect(failedCallCoverage(named, 'claude-code', 'Read')?.coversFailedCalls).toBe(false);
  });

  it('reports a host with no after-tool moment as undefined', () => {
    expect(failedCallCoverage(grid, 'claude-ai-cowork', 'Bash')).toBeUndefined();
  });
});

// Spec section 6.6: an event's presence does not establish coverage of every tool a hook matches.
describe('toolCoverage', () => {
  const grid = loadCapabilityGrid();

  it('reports a documented tool as covered, with how it matched', () => {
    expect(toolCoverage(grid, 'codex', 'before-tool', 'Bash')).toMatchObject({
      status: 'covered',
      matchedBy: 'tool',
    });
    expect(toolCoverage(grid, 'codex', 'before-tool', 'Edit')).toMatchObject({
      status: 'covered',
      matchedBy: 'alias',
      entry: { tool: 'apply_patch' },
    });
    expect(toolCoverage(grid, 'codex', 'before-tool', 'mcp__fs__read_file')).toMatchObject({
      status: 'covered',
      matchedBy: 'pattern',
    });
  });

  it('reports an excluded hosted tool as excluded', () => {
    expect(toolCoverage(grid, 'codex', 'before-tool', 'WebSearch')?.status).toBe('excluded');
  });

  it('reports a tool seen in a run but not documented as observed, not covered', () => {
    expect(toolCoverage(grid, 'codex', 'before-tool', 'webrun')).toMatchObject({
      status: 'observed',
      verified: false,
    });
  });

  it('does not report an unlisted hosted or local tool name as covered', () => {
    for (const tool of ['web_search', 'update_plan', 'Bash2']) {
      expect(toolCoverage(grid, 'codex', 'before-tool', tool)).toBeUndefined();
    }
  });

  it('reports a moment without a tool scope as undefined', () => {
    expect(toolCoverage(grid, 'codex', 'stop', 'Bash')).toBeUndefined();
  });

  it('consults excluded before observed before covered', () => {
    const edited = editedGrid((g) => {
      const scope = g.hosts.codex.hooks.moments['before-tool']?.toolScope;
      if (scope === undefined) {
        throw new Error('fixture: Codex before-tool has a tool scope');
      }
      scope.covered = [{ pattern: '.*' }];
      scope.observed = [{ tool: 'webrun' }, { tool: 'WebSearch' }];
      scope.excluded = [{ tool: 'WebSearch' }];
    });
    expect(toolCoverage(edited, 'codex', 'before-tool', 'WebSearch')?.status).toBe('excluded');
    expect(toolCoverage(edited, 'codex', 'before-tool', 'webrun')?.status).toBe('observed');
    expect(toolCoverage(edited, 'codex', 'before-tool', 'Read')?.status).toBe('covered');
  });

  // Patterns match the whole name.
  it('anchors a pattern at both ends', () => {
    const edited = editedGrid((g) => {
      const scope = g.hosts.codex.hooks.moments['before-tool']?.toolScope;
      if (scope === undefined) {
        throw new Error('fixture: Codex before-tool has a tool scope');
      }
      scope.covered = [{ pattern: 'mcp__' }, { pattern: 'Read' }];
    });
    expect(toolCoverage(edited, 'codex', 'before-tool', 'mcp__fs__read_file')).toBeUndefined();
    expect(toolCoverage(edited, 'codex', 'before-tool', 'ReadFile')).toBeUndefined();
    expect(toolCoverage(edited, 'codex', 'before-tool', 'Read')?.status).toBe('covered');
  });

  // A conclusive characterisation verifies only the statement it is attached to.
  it('verifies a tool entry by a conclusive result it cites, not by one its scope cites', () => {
    const edited = editedGrid((g) => {
      const scope = g.hosts.codex.hooks.moments['before-tool']?.toolScope;
      if (scope === undefined) {
        throw new Error('fixture: Codex before-tool has a tool scope');
      }
      scope.evidence = [evaluation('conclusive')];
      scope.covered = [{ tool: 'Bash' }, { tool: 'Read', evidence: [evaluation('conclusive')] }];
    });
    expect(toolCoverage(edited, 'codex', 'before-tool', 'Bash')).toMatchObject({
      evidence: [evaluation('conclusive')],
      verified: false,
    });
    expect(toolCoverage(edited, 'codex', 'before-tool', 'Read')?.verified).toBe(true);
  });
});

describe('failureBlockingSetting', () => {
  const grid = loadCapabilityGrid();

  it('reports the Claude Code onFailure setting with the evidence that applies to it', () => {
    const setting = failureBlockingSetting(grid, 'claude-code', 'before-tool');
    expect(setting).toMatchObject({
      setting: 'onFailure: "block"',
      minHostVersion: '2.1.295',
      verified: false,
    });
    expect(setting?.evidence).toEqual(
      powerSupport(grid, 'claude-code', 'before-tool', 'block')?.evidence,
    );
  });

  it('reports no setting where the grid records none', () => {
    expect(failureBlockingSetting(grid, 'claude-code', 'stop')).toBeUndefined();
    expect(failureBlockingSetting(grid, 'codex', 'before-tool')).toBeUndefined();
    expect(failureBlockingSetting(grid, 'claude-ai-cowork', 'before-tool')).toBeUndefined();
  });

  it('is not verified by a conclusive result the block power cites, which it inherits', () => {
    const edited = editedGrid((g) => {
      const block = g.hosts['claude-code'].hooks.moments['before-tool']?.powers.block;
      if (block?.failureBlockingSetting === undefined) {
        throw new Error('fixture: Claude Code before-tool has a failure-blocking setting');
      }
      block.evidence = [evaluation('conclusive')];
      delete block.failureBlockingSetting.evidence;
    });
    expect(powerSupport(edited, 'claude-code', 'before-tool', 'block')?.verified).toBe(true);
    expect(failureBlockingSetting(edited, 'claude-code', 'before-tool')?.verified).toBe(false);
  });
});

// Spec section 4.2: Vercel Skills installs from the authored source, and the grid records that gap.
describe('targetGap', () => {
  const grid = loadCapabilityGrid();

  it('validates the targets data file against its schema', () => {
    expect(targetsFileSchema.safeParse(TARGETS_FILE).error?.issues).toBeUndefined();
  });

  it('records the Vercel Skills audience gap, with documentation evidence', () => {
    const gap = targetGap(grid, 'vercel', 'skills.audience');
    expect(gap?.gap).toContain('authored source');
    expect(gap?.evidence.map((e) => e.kind)).toEqual(['documentation']);
    expect(gap?.evidence[0]?.ref).toContain('vercel-labs/skills');
  });

  it('reports no gap where the grid records none', () => {
    expect(targetGap(grid, 'cursor', 'skills.audience')).toBeUndefined();
  });

  it('keeps target gaps out of the hosts', () => {
    expect(Object.keys(grid.hosts)).not.toContain('vercel');
  });
});
