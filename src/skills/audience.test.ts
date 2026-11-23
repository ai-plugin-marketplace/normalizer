/**
 * Tests for reading a skill's audience declaration from its `SKILL.md` frontmatter.
 *
 * Expected values come from the unified model §5.1: each skill states user only, agent only or both,
 * with both as the default; `audience-fallback` is meaningful only with `audience: agent` and defaults
 * to `omit`, which never widens (the skill is reached through the conditional-read projection where
 * that is enabled for the host, and is omitted otherwise); `widen` is opt-in only. Severities and the
 * conditions under which no declaration is returned come from the reader's documented contract.
 *
 * @see ../../docs/specs/unified-model.md section 5.1 (audience), section 9 (open questions)
 * @see https://agentskills.io/specification — `SKILL.md` frontmatter
 * @see https://eemeli.org/yaml/#yaml-parse — how frontmatter values are parsed
 */

import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';

import type { Finding } from '../findings.js';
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

function severities(findings: readonly Finding[]): [Finding['severity'], Finding['code']][] {
  return findings.map((f) => [f.severity, f.code]);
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

  it('defaults an agent-only skill to the omit fallback (§5.1: "omit, the default, never widens")', () => {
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

  // YAML yields non-string values for these; none may be coerced into a recognised audience.
  it.each([
    ['an empty value', 'audience:\n', 'empty'],
    ['an explicit null', 'audience: ~\n', 'empty'],
    ['a boolean', 'audience: true\n', 'boolean true'],
    ['a number', 'audience: 1\n', 'number 1'],
    ['a list', 'audience: [user, agent]\n', 'a list'],
    ['a mapping', 'audience: { who: agent }\n', 'a mapping'],
    ['a different case', 'audience: Agent\n', '"Agent"'],
  ])('rejects %s as an audience and names it in the message', (_label, source, described) => {
    const result = read(source);
    expect(result.declaration).toBeUndefined();
    expect(severities(result.findings)).toEqual([['hard', 'skill-audience-invalid']]);
    expect(result.findings[0]?.message).toContain(`audience is ${described},`);
  });

  it('rejects an unknown fallback with audience: agent as hard and yields no declaration', () => {
    const result = read('audience: agent\naudience-fallback: prefix\n');
    expect(result.declaration).toBeUndefined();
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ severity: 'hard', code: 'skill-audience-invalid' });
    expect(result.findings[0]?.message).toContain('"prefix"');
  });

  it.each([
    ['an empty value', 'audience-fallback:\n'],
    ['an explicit null', 'audience-fallback: ~\n'],
  ])('rejects %s as the fallback of an agent-only skill', (_label, source) => {
    const result = read(`audience: agent\n${source}`);
    expect(result.declaration).toBeUndefined();
    expect(severities(result.findings)).toEqual([['hard', 'skill-audience-invalid']]);
    expect(result.findings[0]?.message).toContain('audience-fallback is empty,');
  });

  it.each(['user', 'both'] as const)(
    'warns that a fallback is ignored with audience: %s and keeps the audience',
    (audience) => {
      const result = read(`audience: ${audience}\naudience-fallback: widen\n`);
      expect(result.declaration).toEqual({ audience });
      expect(severities(result.findings)).toEqual([['soft', 'skill-audience-invalid']]);
      expect(result.findings[0]?.message).toContain('audience-fallback');
    },
  );

  it('warns that a fallback is ignored when the audience defaults to both', () => {
    const result = read('audience-fallback: widen\n');
    expect(result.declaration).toEqual({ audience: 'both' });
    expect(result.findings.map((f) => f.severity)).toEqual(['soft']);
  });

  // Contract: the declaration is withheld only when the audience is unrecognised, or the audience is
  // `agent` and the fallback is unrecognised. Any other audience still returns its declaration.
  it('keeps a non-agent audience when its fallback is unrecognised, reporting it hard and ignored', () => {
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

describe('parseSkillAudienceDeclaration: values that cannot be serialised', () => {
  // Regression: describing the value with JSON.stringify threw on these instead of reporting.
  it('reports a cyclic value from a YAML alias instead of throwing', () => {
    const fm = frontmatter('audience: &x [1, *x]\n');
    const result = parseSkillAudienceDeclaration(fm, CONTEXT);
    expect(result.declaration).toBeUndefined();
    expect(severities(result.findings)).toEqual([['hard', 'skill-audience-invalid']]);
    expect(result.findings[0]?.message).toContain('audience is a list,');
  });

  it('reports a bigint from YAML parsed with intAsBigInt instead of throwing', () => {
    const fm = parseYaml('audience: 10\n', { intAsBigInt: true }) as Record<string, unknown>;
    expect(typeof fm['audience']).toBe('bigint');
    const result = parseSkillAudienceDeclaration(fm, CONTEXT);
    expect(result.declaration).toBeUndefined();
    expect(severities(result.findings)).toEqual([['hard', 'skill-audience-invalid']]);
    expect(result.findings[0]?.message).toContain('audience is bigint 10,');
  });
});

describe('parseSkillAudienceDeclaration: other frontmatter keys', () => {
  it('reads only audience and audience-fallback from the frontmatter', () => {
    const touched = new Set<PropertyKey>();
    const target = frontmatter(yaml`
name: deploy
description: Deploys the service.
disable-model-invocation: true
audience: agent
audience-fallback: widen
`);
    // Records every key the reader looks up, by any route, while answering from the real object.
    const fm = new Proxy(target, {
      get(t, key): unknown {
        touched.add(key);
        return t[key as string];
      },
      has(t, key) {
        touched.add(key);
        return Reflect.has(t, key);
      },
      getOwnPropertyDescriptor(t, key) {
        touched.add(key);
        return Reflect.getOwnPropertyDescriptor(t, key);
      },
      ownKeys(t) {
        touched.add('(all keys)');
        return Reflect.ownKeys(t);
      },
    });
    const result = parseSkillAudienceDeclaration(fm, CONTEXT);
    expect(result.declaration).toEqual({ audience: 'agent', fallback: 'widen' });
    expect([...touched].sort()).toEqual(['audience', 'audience-fallback']);
  });

  it('does not modify the frontmatter', () => {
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

  it('does not take an audience from a YAML __proto__ key', () => {
    const result = read('__proto__: { audience: agent }\n');
    expect(result.declaration).toEqual({ audience: 'both' });
    expect(result.findings).toEqual([]);
  });

  it('does not take an audience from the prototype chain', () => {
    const fm = Object.create({ audience: 'agent' }) as Record<string, unknown>;
    const result = parseSkillAudienceDeclaration(fm, CONTEXT);
    expect(result.declaration).toEqual({ audience: 'both' });
  });
});
