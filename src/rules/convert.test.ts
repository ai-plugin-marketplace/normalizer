/**
 * @see ../../docs/specs/unified-model.md section 11 — Standing instructions
 * @see ../../docs/specs/unified-model.md section 4 — implementation and fidelity
 */
import { describe, expect, it } from 'vitest';

import { readRules, writeRules } from './convert.js';
import type { RuleWriteInput } from './convert.js';
import type { RuleHost, RuleScope } from './model.js';

type Files = Record<string, string>;

/** Converts files between hosts and returns the output with every finding's code and message. */
function convert(
  from: RuleHost,
  to: RuleHost,
  files: Files,
  options: { scope?: RuleScope; pathsFallback?: RuleWriteInput['pathsFallback'] } = {},
) {
  const { scope = 'project', pathsFallback } = options;
  const source = readRules({ host: from, scope, files });
  const target = writeRules({ host: to, scope, rules: source.rules, pathsFallback });
  const findings = [...source.findings, ...target.findings];
  return {
    files: target.files,
    outcomes: target.outcomes,
    codes: findings.map(({ code }) => code),
    text: findings.map(({ message }) => message).join('\n'),
  };
}

const toCodex = (files: Files, options?: Parameters<typeof convert>[3]) =>
  convert('claude', 'codex', files, options);
const toClaude = (files: Files, options?: Parameters<typeof convert>[3]) =>
  convert('codex', 'claude', files, options);

const scoped = (paths: string, body = 'Scoped.') => `---\n${paths}\n---\n\n${body}\n`;

describe('Claude Code to Codex', () => {
  it('puts the main instructions and unscoped rules in one AGENTS.md, in load order', () => {
    const { files, outcomes, codes } = toCodex({
      '.claude/rules/testing.md': 'Test.\n',
      '.claude/rules/code/style.md': 'Style.\n',
      '.claude/CLAUDE.md': 'More.\n',
      'CLAUDE.md': '# Main\n',
      'README.md': 'Not instructions.\n',
    });
    expect(files).toEqual({ 'AGENTS.md': '# Main\n\nMore.\n\nStyle.\n\nTest.\n' });
    expect(codes).toEqual([]);
    expect(outcomes.map(({ subject }) => subject)).toEqual(['.', '.', 'code/style', 'testing']);
    expect(outcomes[0]).toEqual({
      feature: 'rules.instructions',
      subject: '.',
      host: 'codex',
      implementation: 'native',
      fidelity: [],
      findings: [],
    });
  });

  it('keeps instructions for a directory in that directory, and says Codex may not load them', () => {
    const { files, outcomes, codes } = toCodex({
      'CLAUDE.md': 'Root.',
      'pkg/CLAUDE.md': 'Package.',
      'pkg/.claude/rules/a.md': 'Rule.',
    });
    expect(files).toEqual({ 'AGENTS.md': 'Root.\n', 'pkg/AGENTS.md': 'Package.\n\nRule.\n' });
    expect(outcomes.map(({ fidelity }) => fidelity)).toEqual([[], ['weaker'], ['weaker']]);
    expect(codes).toEqual(['rule-differs', 'rule-differs']);
  });

  it.each(['src/api/**', '/src/api/**/*'])('turns the pattern %s into a directory', (pattern) => {
    const { files } = toCodex({ '.claude/rules/api.md': scoped(`paths: "${pattern}"`) });
    expect(files).toEqual({ 'src/api/AGENTS.md': 'Scoped.\n' });
  });

  it.each(['src/**/*.ts', 'src/*', 'src', '**/api/**', '../other/**', '["a/**", "b/**"]'])(
    'leaves out a rule for %s unless the author chooses otherwise',
    (pattern) => {
      const files = {
        'CLAUDE.md': 'Root.',
        '.claude/rules/ts.md': scoped(
          `paths: ${pattern.startsWith('[') ? pattern : JSON.stringify(pattern)}`,
        ),
      };
      const omitted = toCodex(files);
      expect(omitted.files).toEqual({ 'AGENTS.md': 'Root.\n' });
      expect(omitted.codes).toEqual(['rule-omitted']);
      expect(omitted.outcomes[1]).toMatchObject({
        subject: 'ts',
        implementation: 'unavailable',
        fidelity: ['omitted'],
      });

      const stated = toCodex(files, { pathsFallback: 'state' });
      expect(stated.files['AGENTS.md']).toMatch(
        /^Root\.\n\nThe instructions .* match `.*`:\n\nScoped\./,
      );
      expect(stated.outcomes[1]).toMatchObject({
        implementation: 'projection',
        fidelity: ['weaker'],
      });
    },
  );

  it("never puts one person's instructions in a shared file", () => {
    const { files, codes } = toCodex({ 'CLAUDE.md': 'Shared.', 'CLAUDE.local.md': 'Private.' });
    expect(files).toEqual({ 'AGENTS.md': 'Shared.\n' });
    expect(codes).toEqual(['rule-omitted']);
  });

  it('adds the content of imported files once, including nested ones', () => {
    const { files, codes } = toCodex({
      'CLAUDE.md': 'See @docs/a.md.\n\n- **@docs/b.md**\n',
      'docs/a.md': 'A, and @b.md and @team.\n',
      'docs/b.md': 'B.\n',
    });
    expect(files['AGENTS.md']).toBe(
      'See @docs/a.md.\n\n- **@docs/b.md**\n\nContents of `docs/a.md`:\n\nA, and @b.md and @team.\n\nContents of `docs/b.md`:\n\nB.\n',
    );
    expect(codes).toEqual([]);
  });

  it('reports an import whose content was not given', () => {
    const { codes, text } = toCodex({ 'CLAUDE.md': 'See @~/mine.md and @docs/a.md.' });
    expect(codes).toEqual(['rule-import-missing', 'rule-import-missing']);
    expect(text).toContain('`@~/mine.md`');
  });

  it('follows imports four files deep and reports the fifth', () => {
    const { files, text } = toCodex({
      'CLAUDE.md': '@1.md',
      '1.md': 'one @2.md',
      '2.md': 'two @3.md',
      '3.md': 'three @4.md',
      '4.md': 'four @5.md',
      '5.md': 'five',
    });
    expect(files['AGENTS.md']).toContain('four');
    expect(files['AGENTS.md']).not.toContain('five');
    expect(text).toContain('`@5.md`');
  });

  it('warns when the source imports the file the output would replace', () => {
    const { files, codes } = toCodex({
      'CLAUDE.md': '@AGENTS.md\n\nMore.',
      'AGENTS.md': 'Shared.',
    });
    expect(files['AGENTS.md']).toContain('Shared.');
    expect(codes).toEqual(['rule-differs']);
  });

  it('drops what Claude Code does not show the agent', () => {
    const { files } = toCodex({
      'CLAUDE.md':
        '---\nowner: x\n---\n# Main\n<!-- note -->\ntext <!-- kept --> here\n\n```\n<!-- code -->\n```\n',
    });
    expect(files['AGENTS.md']).toBe('# Main\ntext <!-- kept --> here\n\n```\n<!-- code -->\n```\n');
  });

  it('counts the files above when it checks the size limit', () => {
    const half = 'x'.repeat(17_000);
    const { outcomes, text } = toCodex({
      'CLAUDE.md': half,
      'a/CLAUDE.md': half,
      'b/CLAUDE.md': 'Small.',
    });
    expect(text.match(/cuts off the rest/g)).toHaveLength(1);
    expect(outcomes[0]?.fidelity).toEqual([]);
    expect(outcomes[1]?.findings).toHaveLength(2);
  });
});

describe('Codex to Claude Code', () => {
  it('writes a CLAUDE.md for each AGENTS.md', () => {
    const { files, codes, outcomes } = toClaude({
      'AGENTS.md': 'Root.\n',
      'pkg/AGENTS.md': 'Package.\n',
    });
    expect(files).toEqual({ 'CLAUDE.md': 'Root.\n', 'pkg/CLAUDE.md': 'Package.\n' });
    expect(codes).toEqual([]);
    expect(outcomes.every(({ fidelity }) => fidelity.length === 0)).toBe(true);
  });

  it('reads an override in place of AGENTS.md, and reports the file it hides', () => {
    const { files, codes } = toClaude({ 'AGENTS.md': 'Base.', 'AGENTS.override.md': 'Override.' });
    expect(files).toEqual({ 'CLAUDE.md': 'Override.\n' });
    expect(codes).toEqual(['rule-file-ignored']);
  });

  it('lets an empty override hide a project file but not a user file', () => {
    const files = { 'AGENTS.md': 'Base.', 'AGENTS.override.md': '\n' };
    expect(toClaude(files).files).toEqual({});
    expect(toClaude(files, { scope: 'user' }).files).toEqual({ 'CLAUDE.md': 'Base.\n' });
  });

  it('keeps frontmatter, which Claude Code would remove from the first line', () => {
    const { files } = toClaude({ 'AGENTS.md': '---\nowner: x\n---\nText.' });
    expect(files['CLAUDE.md']).toBe('\n---\nowner: x\n---\nText.\n');
  });

  it('reports text that Claude Code would hide or read as an import', () => {
    const { codes, text } = toClaude({
      'AGENTS.md': 'Use @docs/a.md, ask @team, not `@types/node`.\n\n<!-- hidden -->\n',
    });
    expect(codes).toEqual(['rule-differs', 'rule-differs']);
    expect(text).toContain('`@docs/a.md`');
    expect(text).toContain('HTML comment');
  });
});

describe("a user's own files", () => {
  it('converts both ways, relative to the configuration directory', () => {
    const user = { scope: 'user' } as const;
    expect(toCodex({ 'CLAUDE.md': 'Me.', 'rules/a.md': 'Rule.' }, user).files).toEqual({
      'AGENTS.md': 'Me.\n\nRule.\n',
    });
    expect(toClaude({ 'AGENTS.md': 'Me.' }, user).files).toEqual({ 'CLAUDE.md': 'Me.\n' });
  });

  it('has no directory for a pattern, because the pattern applies in every project', () => {
    const { files, codes } = toCodex({ 'rules/a.md': scoped('paths: src/**') }, { scope: 'user' });
    expect(files).toEqual({});
    expect(codes).toEqual(['rule-omitted']);
  });
});

describe('reading Claude Code files', () => {
  const read = (files: Files) => readRules({ host: 'claude', scope: 'project', files });
  const paths = (frontmatter: string) =>
    read({ '.claude/rules/a.md': scoped(frontmatter) }).rules[0]?.paths;

  it('reads patterns as Claude Code does', () => {
    expect(paths('paths: "*.py, src/*.{ts,tsx}"')).toEqual(['*.py', 'src/*.{ts,tsx}']);
    expect(paths('paths: **/*.ts, **/*.md')).toEqual(['**/*.ts', '**/*.md']);
    expect(paths('paths: ["**/*"]')).toEqual(['**/*']);
    expect(paths('paths: ["**"]')).toBeUndefined();
    expect(paths('paths: []')).toBeUndefined();
    expect(paths('description: x')).toBeUndefined();
  });

  it('leaves out a rule whose patterns cannot be read, and keeps the others', () => {
    const { rules, findings } = read({
      '.claude/rules/a.md': scoped('paths: [**/*.ts]'),
      '.claude/rules/b.md': 'Fine.',
    });
    expect(rules).toEqual([{ content: 'Fine.', name: 'b' }]);
    expect(findings).toMatchObject([{ severity: 'hard', code: 'rule-declaration-invalid' }]);
  });

  it('reads AGENTS.md only where no CLAUDE.md takes its place', () => {
    const agents = { 'AGENTS.md': 'Root.', 'a/AGENTS.md': 'A.' };
    const contents = (files: Files) => read(files).rules.map(({ content }) => content);
    expect(contents(agents)).toEqual(['Root.', 'A.']);
    expect(contents({ ...agents, 'a/CLAUDE.md': 'Own.' })).toEqual(['Root.', 'Own.']);
    expect(contents({ ...agents, 'CLAUDE.local.md': 'Mine.' })).toEqual(['Mine.']);
  });

  it('writes back what it read', () => {
    const files = {
      'CLAUDE.md': 'Main, with @docs/a.md.\n',
      '.claude/rules/ts.md': '---\npaths:\n  - "**/*.ts"\n---\n\nScoped.\n',
      'pkg/.claude/rules/b.md': 'Rule.\n',
      'CLAUDE.local.md': 'Mine.\n',
    };
    const { rules } = read({ ...files, 'docs/a.md': 'A.' });
    const output = writeRules({ host: 'claude', scope: 'project', rules });
    expect(output.files).toEqual(files);
    expect(output.findings).toEqual([]);
  });
});

describe('writing declarations', () => {
  it.each([
    [{ content: ' ' }, 'project'],
    [{ content: 'x', paths: ['a'] }, 'project'],
    [{ content: 'x', name: '../a' }, 'project'],
    [{ content: 'x', directory: '/a' }, 'project'],
    [{ content: 'x', personal: true, name: 'a' }, 'project'],
    [{ content: 'x', directory: 'a' }, 'user'],
  ] as const)('refuses %j for a %s', (rule, scope) => {
    const { files, outcomes, findings } = writeRules({ host: 'claude', scope, rules: [rule] });
    expect(files).toEqual({});
    expect(outcomes).toEqual([]);
    expect(findings).toMatchObject([{ severity: 'hard', code: 'rule-declaration-invalid' }]);
  });

  it('refuses a second rule with the same name', () => {
    const rules = [
      { content: 'One.', name: 'a' },
      { content: 'Two.', name: 'a' },
    ];
    const { files, findings } = writeRules({ host: 'claude', scope: 'project', rules });
    expect(files).toEqual({ '.claude/rules/a.md': 'One.\n' });
    expect(findings).toHaveLength(1);
  });

  it('refuses a host it does not know', () => {
    const host = 'cursor' as RuleHost;
    expect(() => readRules({ host, scope: 'project', files: {} })).toThrow('cursor');
  });
});
