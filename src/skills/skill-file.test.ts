/**
 * Tests for splitting a `SKILL.md` into frontmatter and body and rendering it back.
 *
 * A `SKILL.md` is YAML frontmatter between `---` lines followed by Markdown. The frontmatter must be
 * a mapping; a repeated key is a YAML error.
 *
 * @see https://agentskills.io/specification — `SKILL.md` format
 * @see https://yaml.org/spec/1.2.2/#mapping — keys of a mapping are unique
 */

import { describe, expect, it } from 'vitest';

import {
  frontmatterValues,
  parseSkillFile,
  removeFrontmatterKey,
  renderSkillFile,
  frontmatterWriteProblem,
} from './skill-file.js';
import type { SkillFile } from './skill-file.js';

function parsed(content: string): SkillFile {
  const result = parseSkillFile(content);
  if (!result.ok) throw new Error(result.problem);
  return result.file;
}

describe('parseSkillFile', () => {
  it('splits frontmatter from the body and keeps the body byte for byte', () => {
    const file = parsed('---\nname: deploy\n---\n\n# Title\n\n---\nnot frontmatter\n');
    expect(frontmatterValues(file)).toEqual({ name: 'deploy' });
    expect(file.body).toBe('\n# Title\n\n---\nnot frontmatter\n');
  });

  it('treats a file without a frontmatter fence as body only', () => {
    const file = parsed('# Title\n\nname: not-frontmatter\n');
    expect(file.frontmatter).toBeUndefined();
    expect(frontmatterValues(file)).toEqual({});
    expect(renderSkillFile(file)).toBe('# Title\n\nname: not-frontmatter\n');
  });

  it('accepts empty frontmatter', () => {
    const file = parsed('---\n---\nBody.\n');
    expect(frontmatterValues(file)).toEqual({});
    expect(renderSkillFile(file)).toBe('---\n---\nBody.\n');
  });

  it('accepts CRLF line endings around the fence', () => {
    const file = parsed('---\r\nname: deploy\r\n---\r\nBody.\r\n');
    expect(frontmatterValues(file)).toEqual({ name: 'deploy' });
    expect(file.body).toBe('Body.\r\n');
  });

  it('reads frontmatter behind a byte-order mark', () => {
    const file = parsed('\uFEFF---\naudience: user\n---\nBody.\n');
    expect(frontmatterValues(file)).toEqual({ audience: 'user' });
    expect(file.body).toBe('Body.\n');
  });

  it.each([
    ['\n---\naudience: user\n---\nBody.\n', 'not on the first line'],
    ['  \n\n---\naudience: user\n---\n', 'not on the first line'],
    ['---\naudience: user\n\nBody.\n', 'no closing'],
    ['\uFEFF---\naudience: user\n', 'no closing'],
  ])('reports a fence that hosts would not read as frontmatter (%j)', (content, problem) => {
    const result = parseSkillFile(content);
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.problem).toContain(problem);
  });

  it.each(['\n---\n\ntext\n', '---\n\nA thematic break opens this file.\n', '\n\n---\n'])(
    'reads a thematic break at the top of a file without frontmatter as body (%j)',
    (content) => {
      const file = parsed(content);
      expect(file.frontmatter).toBeUndefined();
      expect(renderSkillFile(file)).toBe(content);
    },
  );

  it('reports malformed YAML instead of a partial reading', () => {
    const result = parseSkillFile('---\nname: [unclosed\n---\nBody.\n');
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.problem).toContain('not valid YAML');
  });

  it('reports a repeated key', () => {
    expect(parseSkillFile('---\naudience: user\naudience: both\n---\n')).toMatchObject({
      ok: false,
    });
  });

  it.each(['- a\n- b', 'just text'])('reports frontmatter that is not a mapping (%s)', (yaml) => {
    const result = parseSkillFile(`---\n${yaml}\n---\nBody.\n`);
    expect(result).toEqual({
      ok: false,
      problem: 'frontmatter is not a mapping of keys to values',
    });
  });
});

describe('renderSkillFile', () => {
  it('renders an emptied mapping as empty frontmatter, not as a flow mapping', () => {
    const file = parsed('---\naudience: user\n---\nBody.\n');
    file.frontmatter?.delete('audience');
    expect(renderSkillFile(file)).toBe('---\n---\nBody.\n');
  });

  it('restores the byte-order mark and the CRLF line endings it was read with', () => {
    const file = parsed('\uFEFF---\r\nname: deploy\r\naudience: user\r\n---\r\nBody.\r\n');
    expect(file.bom).toBe(true);
    expect(file.eol).toBe('\r\n');
    file.frontmatter?.delete('audience');
    expect(renderSkillFile(file)).toBe('\uFEFF---\r\nname: deploy\r\n---\r\nBody.\r\n');
  });

  it('keeps comments when the last key is removed', () => {
    const file = parsed(
      '---\n# Reviewed in March.\naudience: user\n# Ask before changing.\n---\nBody.\n',
    );
    if (file.frontmatter === undefined) throw new Error('expected frontmatter');
    removeFrontmatterKey(file.frontmatter, 'audience');
    expect(renderSkillFile(file)).toBe(
      '---\n# Reviewed in March.\n# Ask before changing.\n---\nBody.\n',
    );
  });

  it('moves a comment above a removed key to the key that follows', () => {
    const file = parsed(
      '---\nname: deploy\n# Who may run this.\naudience: user\nlicense: MIT\n---\n',
    );
    if (file.frontmatter === undefined) throw new Error('expected frontmatter');
    removeFrontmatterKey(file.frontmatter, 'audience');
    expect(renderSkillFile(file)).toBe(
      '---\nname: deploy\n# Who may run this.\nlicense: MIT\n---\n',
    );
  });

  it('throws when an edit leaves an alias without its anchor', () => {
    const file = parsed('---\naudience: &who user\nowner: *who\n---\n');
    if (file.frontmatter === undefined) throw new Error('expected frontmatter');
    removeFrontmatterKey(file.frontmatter, 'audience');
    expect(() => renderSkillFile(file)).toThrow(/alias/i);
  });

  it('does not re-wrap a long value the caller did not edit', () => {
    const long = `description: ${'word '.repeat(60).trim()}`;
    const file = parsed(`---\n${long}\naudience: user\n---\nBody.\n`);
    file.frontmatter?.delete('audience');
    expect(renderSkillFile(file)).toBe(`---\n${long}\n---\nBody.\n`);
  });
});

describe('frontmatterWriteProblem', () => {
  /** The frontmatter of `content` after removing `key`. */
  function withoutKey(content: string, key: string): SkillFile {
    const file = parsed(content);
    if (file.frontmatter === undefined) throw new Error('expected frontmatter');
    removeFrontmatterKey(file.frontmatter, key);
    return file;
  }

  it('names an alias whose anchor an edit removed, as rendering would fail on it', () => {
    const file = withoutKey('---\naudience: &who user\nowner: *who\n---\n', 'audience');
    if (file.frontmatter === undefined) throw new Error('expected frontmatter');
    const problem = frontmatterWriteProblem(file.frontmatter);
    expect(problem).toBe('Unresolved alias (the anchor must be set before the alias): who');
    expect(() => renderSkillFile(file)).toThrow(problem);
  });

  it('accepts frontmatter whose aliases all resolve, which renders', () => {
    const file = withoutKey(
      '---\nmodel: &m inherit\naudience: user\nowner: *m\nnested:\n  value: *m\n---\n',
      'audience',
    );
    if (file.frontmatter === undefined) throw new Error('expected frontmatter');
    expect(frontmatterWriteProblem(file.frontmatter)).toBeUndefined();
    expect(() => renderSkillFile(file)).not.toThrow();
  });

  it('accepts an anchor that a removed key alone referred to', () => {
    const file = withoutKey('---\nmodel: &m inherit\naudience: *m\n---\n', 'audience');
    if (file.frontmatter === undefined) throw new Error('expected frontmatter');
    expect(frontmatterWriteProblem(file.frontmatter)).toBeUndefined();
  });

  it('names an alias nested in a collection', () => {
    const file = withoutKey('---\naudience: &who user\nmeta:\n  - *who\n---\n', 'audience');
    if (file.frontmatter === undefined) throw new Error('expected frontmatter');
    expect(frontmatterWriteProblem(file.frontmatter)).toContain(': who');
  });

  it('names an anchor name the YAML writer refuses, which the reader accepts', () => {
    const file = parsed('---\nx-label: &two\u00A0words test\n---\n');
    if (file.frontmatter === undefined) throw new Error('expected frontmatter');
    const problem = frontmatterWriteProblem(file.frontmatter);
    expect(problem).toBe(
      'Anchor must not contain whitespace or control characters: "two\u00A0words"',
    );
    expect(() => renderSkillFile(file)).toThrow(problem);
  });

  it('accepts an alias to an anchor on a collection that contains it', () => {
    const file = parsed('---\nloop: &self\n  - *self\n---\n');
    if (file.frontmatter === undefined) throw new Error('expected frontmatter');
    expect(frontmatterWriteProblem(file.frontmatter)).toBeUndefined();
    expect(() => renderSkillFile(file)).not.toThrow();
  });

  it('checks thousands of anchors and aliases in one pass', () => {
    // Resolving each alias by walking the whole document would take seconds here.
    const rows = Array.from({ length: 8000 }, (_, i) => `  - [&a${String(i)} x, *a${String(i)}]\n`);
    const file = parsed(`---\nx-data:\n${rows.join('')}---\n`);
    if (file.frontmatter === undefined) throw new Error('expected frontmatter');
    const started = performance.now();
    expect(frontmatterWriteProblem(file.frontmatter)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  // The YAML writer is the authority on what can be written: for each document, as read and once
  // the audience key is removed, the check must give the error rendering throws, or none.
  it.each([
    ['an alias to a removed anchor', 'audience: &who user\nowner: *who\n'],
    ['an anchor name with a no-break space', 'x-label: &two\u00A0words test\n'],
    ['an alias name with a no-break space', 'x-label: *two\u00A0words\n'],
    [
      'an alias to an anchor on a set value',
      'x-set: !!set { k: &skipped null }\nx-ref: *skipped\n',
    ],
    ['an unwritable anchor name on a set value', 'x-set: !!set { k: &two\u00A0words null }\n'],
    ['an anchor on a set member', 'x-set: !!set { ? &a k }\nx-ref: *a\n'],
    ['a block set', 'x-set: !!set\n  ? a\n  ? &q b\nx-ref: *q\n'],
    ['an empty set', 'x-set: !!set {}\n'],
    ['an anchor on a plain null value', 'x: { a: &n null }\ny: *n\n'],
    ['an ordered map', 'x: !!omap [ { a: &o 1 } ]\ny: *o\n'],
    ['an anchored collection key', '? &k [a]\n: v\ny: *k\n'],
    ['a merge key', '<<: &m { a: 1 }\nb: *m\n'],
    ['a custom tag', 'x: !foo &t bar\ny: *t\n'],
    ['an alias inside the collection it refers to', 'loop: &self\n  - *self\n'],
    ['an anchor redefined before an alias', 'a: &x 1\naudience: &x 2\nb: *x\n'],
    ['only an anchored root mapping', '&two\u00A0words { audience: user }\n'],
    ['an anchored root mapping with another key', '&two\u00A0words { audience: user, x: 1 }\n'],
    ['nothing', ''],
  ])('agrees with the YAML writer on %s', (_label, yamlText) => {
    for (const removeAudience of [false, true]) {
      const file = parsed(`---\n${yamlText}---\nBody.\n`);
      if (file.frontmatter === undefined) throw new Error('expected frontmatter');
      if (removeAudience) removeFrontmatterKey(file.frontmatter, 'audience');
      let thrown: string | undefined;
      try {
        renderSkillFile(file);
      } catch (error) {
        thrown = error instanceof Error ? error.message : String(error);
      }
      expect(frontmatterWriteProblem(file.frontmatter)).toBe(thrown);
    }
  });
});
