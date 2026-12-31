/**
 * Codex's instruction files: `AGENTS.md`, and `AGENTS.override.md` in its place.
 *
 * @see https://learn.chatgpt.com/docs/agent-configuration/agents-md
 */
import { posix } from 'node:path';

import type { Finding } from '../findings.js';
import { finding, weaken } from './host-form.js';
import type { PlacedRule, RuleFiles, RuleHostForm } from './host-form.js';
import { tidy } from './model.js';
import type { RuleDeclaration, RuleScope } from './model.js';

/** The default of `project_doc_max_bytes`, for all project files of one session together. */
const MAX_PROJECT_BYTES = 32 * 1024;

function read(files: RuleFiles, scope: RuleScope) {
  const findings: Finding[] = [];
  const directories = new Set(
    Object.keys(files)
      .filter((path) => /^AGENTS(?:\.override)?\.md$/.test(posix.basename(path)))
      .map((path) => posix.dirname(path))
      .filter((directory) => scope === 'project' || directory === '.'),
  );
  const rules = [...directories].sort().flatMap((directory): RuleDeclaration[] => {
    const main = posix.join(directory, 'AGENTS.md');
    const override = posix.join(directory, 'AGENTS.override.md');
    // In a project an override counts even when it is empty; in the user's own directory it does not.
    const overrides =
      Object.hasOwn(files, override) && (scope === 'project' || tidy(files[override] ?? '') !== '');
    if (overrides && Object.hasOwn(files, main)) {
      findings.push(
        finding(
          'soft',
          'rule-file-ignored',
          `${main}: Codex reads ${override} instead, so the content of this file is not carried over.`,
        ),
      );
    }
    const content = tidy(files[overrides ? override : main] ?? '');
    if (content === '') return [];
    return [{ content, ...(directory !== '.' && { directory }) }];
  });
  return { rules, findings };
}

/** The directory a rule covers in full, when its patterns say no more than that. */
function wholeDirectory({ paths, directory }: RuleDeclaration): string | undefined {
  const [pattern] = paths ?? [];
  if (pattern === undefined || paths?.length !== 1) return undefined;
  const inner = /^\/?([^*?[\]{}!\\]+)\/\*\*(?:\/\*)?$/.exec(pattern)?.[1];
  if (inner === undefined || posix.normalize(inner) !== inner || /^\.\.?(?:\/|$)/.test(inner)) {
    return undefined;
  }
  return posix.join(directory ?? '.', inner);
}

/** Whether Codex can hold the rule's patterns as the place of a file. */
export function hasNativePlace(rule: RuleDeclaration, scope: RuleScope): boolean {
  return rule.paths === undefined || (scope === 'project' && wholeDirectory(rule) !== undefined);
}

function render({ rule, statePaths }: PlacedRule, imported: Set<string>): string {
  const sections = [tidy(rule.content)];
  if (statePaths) {
    const patterns = (rule.paths ?? []).map((pattern) => `\`${pattern}\``).join(', ');
    const base = rule.directory === undefined ? '' : ` in \`${rule.directory}\``;
    sections.unshift(
      `The instructions in this section${rule.name === undefined ? '' : ` (${rule.name})`} apply only when you work with files${base} that match ${patterns}:`,
    );
  }
  for (const file of rule.imports ?? []) {
    if (imported.has(file.path)) continue;
    imported.add(file.path);
    sections.push(`Contents of \`${file.path}\`:`, tidy(file.content));
  }
  if (statePaths)
    sections.push(`End of the section${rule.name === undefined ? '' : ` (${rule.name})`}.`);
  return sections.join('\n\n');
}

function write(placed: readonly PlacedRule[], scope: RuleScope): Record<string, string> {
  const groups = new Map<string, PlacedRule[]>();
  for (const item of placed) {
    const directory =
      (item.statePaths ? undefined : wholeDirectory(item.rule)) ?? item.rule.directory;
    const path = posix.join(directory ?? '.', 'AGENTS.md');
    groups.set(path, [...(groups.get(path) ?? []), item]);
    if (directory !== undefined) {
      weaken(
        item,
        `${path}: Codex loads this file by itself only in a session started in \`${directory}\` or below. In any other session the agent has to open it.`,
      );
    }
    if (item.rule.imports?.some((file) => file.path === path) === true) {
      item.findings.push(
        finding(
          'soft',
          'rule-differs',
          `${path}: the source imports this same file, so the output repeats its content together with the instructions around it.`,
          'Both hosts already share the file. Writing the output over it and converting again would add those instructions twice.',
        ),
      );
    }
  }

  const files: Record<string, string> = {};
  for (const [path, items] of groups) {
    const imported = new Set<string>();
    files[path] = `${items.map((item) => render(item, imported)).join('\n\n')}\n`;
  }
  if (scope === 'project') reportSize(files, groups);
  return files;
}

/** Codex cuts off what exceeds its limit, counted from the project's root down. */
function reportSize(
  files: Readonly<Record<string, string>>,
  groups: ReadonlyMap<string, readonly PlacedRule[]>,
): void {
  for (const [path, items] of groups) {
    const directory = posix.dirname(path);
    const total = Object.entries(files)
      .filter(([other]) => {
        const above = posix.dirname(other);
        return above === '.' || directory === above || directory.startsWith(`${above}/`);
      })
      .reduce((sum, [, text]) => sum + Buffer.byteLength(text), 0);
    if (total > MAX_PROJECT_BYTES) {
      const message = `${path}: with the files above it this comes to ${total.toString()} bytes. Codex reads ${MAX_PROJECT_BYTES.toString()} by default and cuts off the rest.`;
      for (const item of items) {
        weaken(
          item,
          message,
          'Shorten the instructions, or raise `project_doc_max_bytes` in config.toml.',
        );
      }
    }
  }
}

export const codexForm: RuleHostForm = { label: 'Codex', read, write };
