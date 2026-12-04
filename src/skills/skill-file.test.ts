/**
 * Tests for splitting a `SKILL.md` into frontmatter and body and rendering it back.
 *
 * A `SKILL.md` is YAML frontmatter between `---` lines followed by Markdown. The frontmatter must be
 * a mapping; a repeated key is a YAML error.
 *
 * @see https://agentskills.io/specification — `SKILL.md` format
 * @see https://yaml.org/spec/1.2.2/#mapping — keys of a mapping are unique
 */

import type { Document } from 'yaml';
import { describe, expect, it } from 'vitest';

import {
  frontmatterValues,
  parseSkillFile,
  removeFrontmatterKey,
  renderSkillFile,
  writeFrontmatter,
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

describe('writeFrontmatter', () => {
  /** The frontmatter of `content` after removing `key`. */
  function withoutKey(content: string, key: string): SkillFile & { frontmatter: Document } {
    const file = parsed(content);
    if (file.frontmatter === undefined) throw new Error('expected frontmatter');
    removeFrontmatterKey(file.frontmatter, key);
    return { ...file, frontmatter: file.frontmatter };
  }

  /** The error rendering the file throws, or `undefined`. */
  function renderError(file: SkillFile): string | undefined {
    try {
      renderSkillFile(file);
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  it('writes the text rendering puts between the fences, which rendering then reuses', () => {
    const file = withoutKey(
      '---\n# Who.\nname: deploy\naudience: user\nmetadata: { owner: ops }\n---\nBody.\n',
      'audience',
    );
    const written = writeFrontmatter(file.frontmatter);
    expect(written).toEqual({ text: '# Who.\nname: deploy\nmetadata: { owner: ops }\n' });
    if (!('text' in written)) throw new Error('expected text');
    expect(renderSkillFile(file, written.text)).toBe(renderSkillFile(file));
  });

  it('writes frontmatter left without keys as its comments', () => {
    const file = withoutKey('---\n# Only a comment.\naudience: user\n---\nBody.\n', 'audience');
    expect(writeFrontmatter(file.frontmatter)).toEqual({ text: '# Only a comment.\n' });
  });

  it.each([
    ['an alias whose anchor an edit removed', 'audience: &who user\nowner: *who\n'],
    ['an anchor name the writer refuses', 'x-label: &two\u00A0words test\n'],
    ['an alias to an anchor on a set value', 'x-set: !!set { k: &s null }\nx-ref: *s\n'],
    ['an alias to an anchor on a mapping written as a number', 'x: !!int { k: &s 1 }\ny: *s\n'],
  ])('reports %s in the words of the error rendering throws', (_label, yamlText) => {
    const file = withoutKey(`---\n${yamlText}---\nBody.\n`, 'audience');
    const problem = renderError(file);
    expect(problem).toBeDefined();
    expect(writeFrontmatter(file.frontmatter)).toEqual({ problem });
  });

  it('names the alias whose anchor is gone', () => {
    const file = withoutKey('---\naudience: &who user\nowner: *who\n---\n', 'audience');
    expect(writeFrontmatter(file.frontmatter)).toEqual({
      problem: 'Unresolved alias (the anchor must be set before the alias): who',
    });
  });
});
