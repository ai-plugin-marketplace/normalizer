/**
 * Tests for reading a skill's audience declaration from its `SKILL.md` frontmatter.
 *
 * Expected values come from the unified model: each skill states user only, agent only or both, with
 * both as the default (§5.1); omission is the default fallback for an agent-only skill on a host that
 * cannot hide it, and the `agent-only-` prefix (`widen`) is opt-in only (§5.1, §4.3).
 *
 * @see ../../docs/specs/unified-model.md section 5.1 (audience), section 4.3 (fallback defaults)
 * @see https://agentskills.io/specification — `SKILL.md` frontmatter
 */

import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';

import { parseSkillAudienceDeclaration } from './audience.js';

const yaml = String.raw;

const CONTEXT = { skill: 'deploy', plugin: 'ops' } as const;

/** Parses a frontmatter block the way the host validators do, so tests read like real `SKILL.md`. */
function frontmatter(source: string): Record<string, unknown> {
  return parseYaml(source) as Record<string, unknown>;
}

function read(source: string) {
  return parseSkillAudienceDeclaration(frontmatter(source), CONTEXT);
}

describe('parseSkillAudienceDeclaration: valid declarations', () => {
  it('defaults to both when no audience is stated (§5.1: "both (the default)")', () => {
    const result = read(yaml`
name: deploy
description: Deploys the service.
`);
    expect(result.declaration).toEqual({ audience: 'both' });
    expect(result.findings).toEqual([]);
  });

  it.each(['user', 'both'] as const)('reads audience: %s', (audience) => {
    const result = read(`audience: ${audience}\n`);
    expect(result.declaration).toEqual({ audience });
    expect(result.findings).toEqual([]);
  });

  it('defaults an agent-only skill to the omit fallback (§5.1: omission is the default)', () => {
    const result = read('audience: agent\n');
    expect(result.declaration).toEqual({ audience: 'agent', fallback: 'omit' });
    expect(result.findings).toEqual([]);
  });

  it.each(['omit', 'widen'] as const)(
    'reads audience-fallback: %s with audience: agent',
    (fallback) => {
      const result = read(`audience: agent\naudience-fallback: ${fallback}\n`);
      expect(result.declaration).toEqual({ audience: 'agent', fallback });
      expect(result.findings).toEqual([]);
    },
  );
});

describe('parseSkillAudienceDeclaration: invalid declarations', () => {
  it('rejects an unknown audience as hard and yields no declaration', () => {
    const result = read('audience: agnet\n');
    expect(result.declaration).toBeUndefined();
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      severity: 'hard',
      code: 'skill-audience-invalid',
      plugin: 'ops',
    });
    expect(result.findings[0]?.message).toContain('deploy');
    expect(result.findings[0]?.message).toContain('"agnet"');
  });

  it.each([
    ['an empty value', 'audience:\n'],
    ['a list', 'audience: [user, agent]\n'],
    ['a different case', 'audience: Agent\n'],
  ])('rejects %s as an audience', (_label, source) => {
    const result = read(source);
    expect(result.declaration).toBeUndefined();
    expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
      ['hard', 'skill-audience-invalid'],
    ]);
  });

  it('rejects an unknown fallback as hard and yields no declaration', () => {
    const result = read('audience: agent\naudience-fallback: prefix\n');
    expect(result.declaration).toBeUndefined();
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ severity: 'hard', code: 'skill-audience-invalid' });
    expect(result.findings[0]?.message).toContain('"prefix"');
  });

  it.each(['user', 'both'] as const)(
    'warns that a fallback is ignored with audience: %s and keeps the audience',
    (audience) => {
      const result = read(`audience: ${audience}\naudience-fallback: widen\n`);
      expect(result.declaration).toEqual({ audience });
      expect(result.findings.map((f) => [f.severity, f.code])).toEqual([
        ['soft', 'skill-audience-invalid'],
      ]);
      expect(result.findings[0]?.message).toContain('audience-fallback');
    },
  );

  it('warns that a fallback is ignored when the audience defaults to both', () => {
    const result = read('audience-fallback: widen\n');
    expect(result.declaration).toEqual({ audience: 'both' });
    expect(result.findings.map((f) => f.severity)).toEqual(['soft']);
  });

  it('reports both an unknown fallback and its misplacement on a non-agent audience', () => {
    const result = read('audience: user\naudience-fallback: prefix\n');
    expect(result.declaration).toEqual({ audience: 'user' });
    expect(result.findings.map((f) => f.severity)).toEqual(['hard', 'soft']);
  });

  it('reports only the unknown audience when a fallback accompanies it', () => {
    const result = read('audience: nobody\naudience-fallback: widen\n');
    expect(result.declaration).toBeUndefined();
    expect(result.findings.map((f) => f.severity)).toEqual(['hard']);
  });

  it('omits the plugin from findings when it is not known', () => {
    const result = parseSkillAudienceDeclaration({ audience: 'x' }, { skill: 'deploy' });
    expect(result.findings[0]).not.toHaveProperty('plugin');
  });
});

describe('parseSkillAudienceDeclaration: other frontmatter keys', () => {
  it('neither reads nor modifies keys other than audience and audience-fallback', () => {
    const fm = frontmatter(yaml`
name: deploy
description: Deploys the service.
disable-model-invocation: true
user-invocable: false
audience: agent
audience-fallback: widen
`);
    const before = structuredClone(fm);
    const result = parseSkillAudienceDeclaration(fm, CONTEXT);
    expect(fm).toEqual(before);
    expect(result.declaration).toEqual({ audience: 'agent', fallback: 'widen' });
    expect(result.findings).toEqual([]);
  });

  it('is not influenced by host-native invocation keys when no audience is stated', () => {
    const result = read('disable-model-invocation: true\nuser-invocable: false\n');
    expect(result.declaration).toEqual({ audience: 'both' });
  });

  it('does not take an audience from the prototype chain', () => {
    const fm = Object.create({ audience: 'agent' }) as Record<string, unknown>;
    const result = parseSkillAudienceDeclaration(fm, CONTEXT);
    expect(result.declaration).toEqual({ audience: 'both' });
  });
});
