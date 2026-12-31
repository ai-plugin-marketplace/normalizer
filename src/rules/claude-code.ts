/**
 * Claude Code's instruction files: `CLAUDE.md`, `CLAUDE.local.md` and `.claude/rules/`.
 *
 * @see https://code.claude.com/docs/en/memory.md
 */
import { posix } from 'node:path';
import { parse, stringify } from 'yaml';

import type { Finding } from '../findings.js';
import { finding, weaken } from './host-form.js';
import type { PlacedRule, RuleFiles, RuleHostForm } from './host-form.js';
import {
  hasBlockComment,
  importReferences,
  looksLikeFile,
  stripBlockComments,
} from './markdown.js';
import { tidy } from './model.js';
import type { RuleDeclaration, RuleScope } from './model.js';

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)(?:^|\r?\n)---[ \t]*(?:\r?\n|$)/;

/** How many files deep an import may itself import. */
const MAX_IMPORT_DEPTH = 4;

/** Where an instruction file applies, or `undefined` for a file that is not one. */
interface Location {
  readonly directory: string;
  readonly kind: 'main' | 'rule' | 'personal' | 'agents';
  readonly name?: string;
}

function locate(path: string, scope: RuleScope): Location | undefined {
  if (scope === 'user') {
    if (path === 'CLAUDE.md') return { directory: '.', kind: 'main' };
    const name = /^rules\/(.+)\.md$/.exec(path)?.[1];
    return name === undefined ? undefined : { directory: '.', kind: 'rule', name };
  }
  const rule = /^(?:(.+)\/)?\.claude\/rules\/(.+)\.md$/.exec(path);
  if (rule?.[2] !== undefined) {
    return { directory: rule[1] ?? '.', kind: 'rule', name: rule[2] };
  }
  const main = /^(?:(.+)\/)?(CLAUDE|CLAUDE\.local|AGENTS)\.md$/.exec(path);
  if (main === null) return undefined;
  const folder = main[1] ?? '.';
  if (main[2] === 'CLAUDE.local') return { directory: folder, kind: 'personal' };
  return {
    directory: posix.basename(folder) === '.claude' ? posix.dirname(folder) : folder,
    kind: main[2] === 'AGENTS' ? 'agents' : 'main',
  };
}

const ORDER = ['agents', 'main', 'rule', 'personal'] as const;

/** The order Claude Code loads files in. It takes rules in no set order, so they go by path. */
function byLoadOrder(a: [string, Location], b: [string, Location]): number {
  const depth = ({ directory }: Location) => (directory === '.' ? 0 : directory.split('/').length);
  const compare = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return (
    depth(a[1]) - depth(b[1]) ||
    compare(a[1].directory, b[1].directory) ||
    ORDER.indexOf(a[1].kind) - ORDER.indexOf(b[1].kind) ||
    // `CLAUDE.md` comes before `.claude/CLAUDE.md`.
    (a[1].kind === 'main' ? a[0].length - b[0].length : 0) ||
    compare(a[0], b[0])
  );
}

/** Splits a comma-separated list of patterns, leaving the commas inside braces. */
function splitPatterns(text: string): string[] {
  return text.split(/,(?![^{}]*\})/);
}

/**
 * The glob patterns in a rule's frontmatter, or `undefined` for a rule that always applies. As
 * Claude Code does, reads `paths: **\/*.ts`, which is not valid YAML, as a string.
 *
 * @throws If the frontmatter cannot be read, or the patterns would match nothing.
 */
function readPaths(frontmatter: string): string[] | undefined {
  const options = { uniqueKeys: false, logLevel: 'silent' } as const;
  let data: unknown;
  try {
    data = parse(frontmatter, options);
  } catch {
    const quoted = frontmatter.replace(
      /^([\w-]+):[ \t]+([^\s"'[].*?)[ \t]*\r?$/gm,
      (_line, key: string, value: string) => `${key}: ${JSON.stringify(value)}`,
    );
    data = parse(quoted, options);
  }
  const paths =
    typeof data === 'object' && data !== null ? (data as { paths?: unknown }).paths : undefined;
  const listed =
    typeof paths === 'string' ? splitPatterns(paths) : Array.isArray(paths) ? paths : [];
  const patterns = listed
    .filter((pattern): pattern is string => typeof pattern === 'string')
    .map((pattern) => pattern.trim())
    .filter((pattern) => pattern !== '');
  // Claude Code loads a rule at the start of a session when its only pattern is `**`.
  return patterns.every((pattern) => pattern === '**') ? undefined : patterns;
}

/** The files a document imports, in the order Claude Code loads them, and what cannot be loaded. */
function readImports(path: string, content: string, files: RuleFiles) {
  const imports: { path: string; content: string }[] = [];
  const missing: string[] = [];
  const seen = new Set([path]);
  const visit = (from: string, text: string, depth: number) => {
    for (const reference of importReferences(text)) {
      const target = posix.join(posix.dirname(from), reference);
      const inFiles = !/^[~/]/.test(reference) && Object.hasOwn(files, target);
      if (!inFiles) {
        if (looksLikeFile(reference)) missing.push(reference);
      } else if (depth > MAX_IMPORT_DEPTH) {
        missing.push(reference);
      } else if (!seen.has(target)) {
        seen.add(target);
        const raw = files[target] ?? '';
        const body = target.endsWith('.md')
          ? tidy(stripBlockComments(withoutFrontmatter(raw)))
          : tidy(raw);
        imports.push({ path: target, content: body });
        visit(target, body, depth + 1);
      }
    }
  };
  visit(path, content, 1);
  return { imports: imports.filter((file) => file.content !== ''), missing };
}

function withoutFrontmatter(text: string): string {
  return text.replace(FRONTMATTER, '');
}

function read(files: RuleFiles, scope: RuleScope) {
  const findings: Finding[] = [];
  const located = Object.keys(files)
    .map((path): [string, Location | undefined] => [path, locate(path, scope)])
    .filter((entry): entry is [string, Location] => entry[1] !== undefined);

  // Claude Code reads a project's AGENTS.md only where there is no CLAUDE.md or CLAUDE.local.md: none
  // in the root, and none in the file's own directory.
  const own = new Set(
    located
      .filter(([, { kind }]) => kind === 'main' || kind === 'personal')
      .map(([, { directory }]) => directory),
  );
  const loaded = located.filter(
    ([, { kind, directory }]) => kind !== 'agents' || (!own.has('.') && !own.has(directory)),
  );

  const rules = loaded.sort(byLoadOrder).flatMap(([path, location]): RuleDeclaration[] => {
    const raw = (files[path] ?? '').replace(/^\uFEFF/, '');
    let paths: string[] | undefined;
    if (location.kind === 'rule') {
      try {
        paths = readPaths(FRONTMATTER.exec(raw)?.[1] ?? '');
      } catch {
        findings.push(
          finding(
            'hard',
            'rule-declaration-invalid',
            `${path}: the frontmatter is not valid YAML, so which files the rule is for is not known. The rule is left out.`,
            'Put quotes around each pattern in `paths`.',
          ),
        );
        return [];
      }
    }
    const content = tidy(stripBlockComments(withoutFrontmatter(raw)));
    if (content === '') return [];
    const { imports, missing } = readImports(path, content, files);
    for (const reference of missing) {
      findings.push(
        finding(
          'soft',
          'rule-import-missing',
          `${path}: \`@${reference}\` is not among the files given, or is imported too deeply, so its content is not carried over.`,
          'If it names a file with instructions, pass that file too. If not, put it in backticks.',
        ),
      );
    }
    return [
      {
        content,
        ...(location.name !== undefined && { name: location.name }),
        ...(location.directory !== '.' && { directory: location.directory }),
        ...(paths !== undefined && { paths }),
        ...(location.kind === 'personal' && { personal: true }),
        ...(imports.length > 0 && { imports }),
      },
    ];
  });
  return { rules, findings };
}

function pathOf({ directory, name, personal }: RuleDeclaration, scope: RuleScope): string {
  if (name !== undefined) {
    return posix.join(directory ?? '.', scope === 'user' ? '' : '.claude', 'rules', `${name}.md`);
  }
  return posix.join(directory ?? '.', personal === true ? 'CLAUDE.local.md' : 'CLAUDE.md');
}

function write(placed: readonly PlacedRule[], scope: RuleScope): Record<string, string> {
  const files = new Map<string, string>();
  for (const item of placed) {
    const { rule } = item;
    const path = pathOf(rule, scope);
    if (hasBlockComment(rule.content)) {
      weaken(
        item,
        `${path}: Claude Code does not show the agent an HTML comment that stands on its own.`,
      );
    }
    const imported = new Set(rule.imports?.map((file) => file.path));
    for (const reference of importReferences(rule.content)) {
      if (looksLikeFile(reference) && !imported.has(posix.join(posix.dirname(path), reference))) {
        item.findings.push(
          finding(
            'soft',
            'rule-differs',
            `${path}: Claude Code reads \`@${reference}\` as an import, and loads that file if it exists.`,
            'Put it in backticks to keep it as text.',
          ),
        );
      }
    }
    const before = files.get(path);
    let text = tidy(rule.content);
    if (rule.paths !== undefined) {
      text = `---\n${stringify({ paths: rule.paths }, { lineWidth: 0 })}---\n\n${text}`;
    } else if (before === undefined && FRONTMATTER.test(text)) {
      // Claude Code removes frontmatter, but only from the first line.
      text = `\n${text}`;
    }
    files.set(path, before === undefined ? `${text}\n` : `${before}\n${text}\n`);
  }
  return Object.fromEntries(files);
}

export const claudeCodeForm: RuleHostForm = { label: 'Claude Code', read, write };
