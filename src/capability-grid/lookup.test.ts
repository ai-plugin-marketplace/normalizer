/**
 * Tests for the capability grid's data files and the lookup transforms read them through.
 *
 * The data cases pin facts that the evaluation records and host documentation establish, and the
 * lookup cases pin the evidence gate: native mappings default on while unverified, projections
 * default on only once a passing evaluation verifies them.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 5, 6, 7 and 8
 * @see ../../docs/capability-grid.md
 * @see https://learn.chatgpt.com/docs/hooks.md
 * @see https://code.claude.com/docs/en/hooks.md
 */
import { describe, expect, it } from 'vitest';
import {
  assembleGrid,
  failedCallCoverage,
  loadCapabilityGrid,
  momentSupport,
  powerSupport,
  readHostFile,
  skillSupport,
} from './lookup.js';
import { HOST_IDS, hostFileSchema, MOMENT_IDS, POWER_IDS } from './schema.js';
import type { Grid, HostId, Support } from './schema.js';

const FILES = Object.fromEntries(HOST_IDS.map((host) => [host, readHostFile(host)])) as Record<
  HostId,
  unknown
>;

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
    expect(() => assembleGrid({ ...FILES, codex: FILES['claude-code'] })).toThrow(
      /describes claude-code/,
    );
  });
});

describe('seeded facts', () => {
  const grid = loadCapabilityGrid();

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
    const explicit = grid.hosts.codex.skills.activation.find((a) => a.trigger === 'explicit');
    expect(explicit?.signal).toBe('prompt-form');
    expect(explicit?.evidence).toContainEqual(
      expect.objectContaining({ kind: 'evaluation', arm: 'explicit', n: 5, result: 'pass' }),
    );
  });

  it('Codex caps a plugin skill body at 8,000 bytes on explicit load, from source only', () => {
    const cap = grid.hosts.codex.skills.limits.find((l) => l.subject === 'explicit-load-body');
    expect(cap).toMatchObject({ amount: 8000, unit: 'bytes', scope: 'plugin' });
    expect(cap?.evidence.every((e) => e.kind === 'source')).toBe(true);
  });

  it('Claude Code retains invoked skill bodies within 5,000 and 25,000 tokens', () => {
    const limits = grid.hosts['claude-code'].skills.limits;
    expect(limits).toContainEqual(expect.objectContaining({ amount: 5000, unit: 'tokens' }));
    expect(limits).toContainEqual(expect.objectContaining({ amount: 25000, unit: 'tokens' }));
  });

  it('every moment of Claude.ai Chat is unavailable, because chat ignores plugin hooks', () => {
    for (const moment of MOMENT_IDS) {
      expect(momentSupport(grid, 'claude-ai-chat', moment)?.implementation).toBe('unavailable');
      for (const power of POWER_IDS) {
        expect(powerSupport(grid, 'claude-ai-chat', moment, power)?.granted).toBe(false);
      }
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

  it('selects the project override for a Codex user-only skill: weaker, failed evaluation', () => {
    const answer = skillSupport(grid, 'codex', 'userOnly', 'project');
    expect(answer.support.fidelity).toEqual(['weaker']);
    expect(answer.verified).toBe(false);
    expect(answer.enabledByDefault).toBe(true);
  });

  it('selects the plugin override for a Codex user-only skill: full fidelity, unverified', () => {
    const answer = skillSupport(grid, 'codex', 'userOnly', 'plugin');
    expect(answer.support.fidelity).toEqual([]);
    expect(answer.verified).toBe(false);
  });

  it('never returns the scope map inside the answer', () => {
    expect(skillSupport(grid, 'codex', 'userOnly').support).not.toHaveProperty('scopes');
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

  it('applies the gate to hand-built projections with and without a passing evaluation', () => {
    const projection = (evidence: Support['evidence']): Grid => {
      const base = loadCapabilityGrid();
      const dynamicContext: Support = {
        implementation: 'projection',
        fidelity: [],
        mechanism: 'Body rewrite.',
        evidence,
      };
      const host = base.hosts['claude-ai-chat'];
      return {
        ...base,
        hosts: {
          ...base.hosts,
          'claude-ai-chat': { ...host, skills: { ...host.skills, dynamicContext } },
        },
      };
    };
    const doc = { kind: 'documentation', ref: 'https://example.com', date: '2026-11-23' } as const;
    const evaluation = {
      kind: 'evaluation',
      ref: 'evals/manifests/3.json',
      hostVersion: 'web',
      n: 10,
      result: 'pass',
      date: '2026-11-23',
    } as const;
    expect(
      skillSupport(projection([doc]), 'claude-ai-chat', 'dynamicContext').enabledByDefault,
    ).toBe(false);
    expect(
      skillSupport(projection([doc, evaluation]), 'claude-ai-chat', 'dynamicContext')
        .enabledByDefault,
    ).toBe(true);
    expect(
      skillSupport(
        projection([{ ...evaluation, result: 'fail' }]),
        'claude-ai-chat',
        'dynamicContext',
      ).enabledByDefault,
    ).toBe(false);
  });
});

describe('momentSupport and powerSupport', () => {
  const grid = loadCapabilityGrid();

  it('reports an unrecorded moment as undefined rather than unavailable', () => {
    expect(momentSupport(grid, 'claude-ai-cowork', 'before-tool')).toBeUndefined();
    expect(powerSupport(grid, 'claude-ai-cowork', 'before-tool', 'block')).toBeUndefined();
  });

  // Codex documentation: an "ask" answer from PreToolUse fails the hook and the call continues.
  it('records that an ask answer before a Codex tool call lets the call proceed', () => {
    expect(powerSupport(grid, 'codex', 'before-tool', 'ask-user')).toMatchObject({
      granted: false,
      askProceeds: true,
    });
  });

  it('records that a failing Codex before-tool hook does not block the call', () => {
    expect(powerSupport(grid, 'codex', 'before-tool', 'block')).toMatchObject({
      granted: true,
      blocksOnHandlerFailure: false,
    });
  });

  it('inherits the moment evidence for a power that cites none', () => {
    const power = powerSupport(grid, 'codex', 'before-tool', 'block');
    expect(power?.evidence).toEqual(grid.hosts.codex.hooks.moments['before-tool']?.evidence);
    expect(power?.verified).toBe(false);
  });

  it('uses the power evidence when it cites its own: Codex SessionStart context, evaluation 13', () => {
    expect(powerSupport(grid, 'codex', 'session-start', 'add-context')).toMatchObject({
      granted: true,
      verified: true,
    });
    expect(momentSupport(grid, 'codex', 'session-start')?.verified).toBe(false);
  });
});

describe('failedCallCoverage', () => {
  const grid = loadCapabilityGrid();

  // Evaluation 11: only a failed shell call reaches PostToolUse on Codex 0.171.0.
  it('records Codex failed-call delivery per tool, verified by evaluation 11', () => {
    expect(failedCallCoverage(grid, 'codex', 'Bash')).toEqual({ covered: true, verified: true });
    for (const tool of ['apply_patch', 'mcp__<server>__<tool>', 'webrun']) {
      expect(failedCallCoverage(grid, 'codex', tool)).toEqual({ covered: false, verified: true });
    }
  });

  it('falls back to the * entry for a tool with no entry of its own', () => {
    expect(failedCallCoverage(grid, 'claude-code', 'Read')).toEqual({
      covered: false,
      verified: false,
    });
  });

  it('reports a tool the grid does not record as undefined', () => {
    expect(failedCallCoverage(grid, 'codex', 'update_plan')).toBeUndefined();
    expect(failedCallCoverage(grid, 'claude-ai-cowork', 'Bash')).toBeUndefined();
  });
});
