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

import { frontmatterValues, parseSkillFile, renderSkillFile } from './skill-file.js';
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

  it('does not re-wrap a long value the caller did not edit', () => {
    const long = `description: ${'word '.repeat(60).trim()}`;
    const file = parsed(`---\n${long}\naudience: user\n---\nBody.\n`);
    file.frontmatter?.delete('audience');
    expect(renderSkillFile(file)).toBe(`---\n${long}\n---\nBody.\n`);
  });
});
