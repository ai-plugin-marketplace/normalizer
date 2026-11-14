/**
 * Tests for the shared Open Plugins conformance helpers.
 *
 * The name grammar under test is the Agent Plugins 1.0.0 spec §5.5 grammar; the advisories are the
 * SOFT, portability-only nudges of spec §7 / OP-D10 (they must never be hard).
 *
 * @see docs/specs/open-plugins-target.md §7
 * @see https://agent-plugins.org/specification.md
 * @see https://github.com/agentplugins/agent-plugins-spec/blob/v1.0.0/spec/1.0.0.md
 */

import { describe, expect, it } from 'vitest';

import {
  isValidOpenPluginsName,
  nameGrammarConformanceFindings,
  openPluginsNameSchema,
} from './open-plugins-conformance.js';

// ---------------------------------------------------------------------------
// isValidOpenPluginsName + openPluginsNameSchema (spec 1.0.0 §5.5)
// ---------------------------------------------------------------------------

describe('isValidOpenPluginsName', () => {
  it.each(['a', 'skill-evaluator', '0abc', 'a.b', 'a1.b2-c3'])('accepts %s', (name) => {
    expect(isValidOpenPluginsName(name)).toBe(true);
  });

  it.each(['', 'a--b', 'abc-', 'abc.', '-abc', 'a..b', 'MyPlugin', 'a'.repeat(65)])(
    'rejects %s',
    (name) => {
      expect(isValidOpenPluginsName(name)).toBe(false);
    },
  );

  it('the Zod schema agrees with the predicate', () => {
    expect(openPluginsNameSchema.safeParse('a.b').success).toBe(true);
    expect(openPluginsNameSchema.safeParse('a--b').success).toBe(false);
    expect(openPluginsNameSchema.safeParse('abc-').success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// nameGrammarConformanceFindings (spec §7)
// ---------------------------------------------------------------------------

describe('nameGrammarConformanceFindings', () => {
  it('emits one SOFT open-plugins-conformance finding for an Open-Plugins-illegal name', () => {
    const findings = nameGrammarConformanceFindings(
      'my-plugin',
      '.claude-plugin/plugin.json',
      'a--b',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      severity: 'soft',
      code: 'open-plugins-conformance',
      plugin: 'my-plugin',
    });
    expect(findings[0]?.message).toContain('a--b');
    expect(findings[0]?.hint).toBeDefined();
  });

  it('also flags a trailing hyphen (native-legal scaffold slug, Open-Plugins-illegal)', () => {
    expect(nameGrammarConformanceFindings('p', '.cursor-plugin/plugin.json', 'abc-')).toHaveLength(
      1,
    );
  });

  it('emits nothing for an Open-Plugins-valid name', () => {
    expect(
      nameGrammarConformanceFindings('p', '.claude-plugin/plugin.json', 'skill-evaluator'),
    ).toEqual([]);
  });

  it('emits nothing for a non-string name (nothing to advise on)', () => {
    expect(nameGrammarConformanceFindings('p', '.claude-plugin/plugin.json', undefined)).toEqual(
      [],
    );
    expect(nameGrammarConformanceFindings('p', '.claude-plugin/plugin.json', 42)).toEqual([]);
  });
});
