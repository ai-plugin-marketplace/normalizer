/**
 * Reading and writing standing instructions for one host.
 *
 * What a host supports is read from the capability grid; how it names and lays out its files is in
 * that host's own module. This module holds the rules that are the same for every host.
 *
 * @see ../../docs/specs/unified-model.md section 11
 */
import { posix } from 'node:path';

import { hostForTarget } from '../build-targets.js';
import { loadCapabilityGrid, ruleSupport } from '../capability-grid/lookup.js';
import type { HostId } from '../capability-grid/schema.js';
import type { Finding } from '../findings.js';
import type { FeatureOutcome } from '../outcome-report.js';
import { claudeCodeForm } from './claude-code.js';
import { codexForm, hasNativePlace } from './codex.js';
import { finding } from './host-form.js';
import type { Departure, PlacedRule, RuleHostForm } from './host-form.js';
import { ruleProblem, ruleSubject } from './model.js';
import type { RuleDeclaration, RuleHost, RuleScope } from './model.js';

const FORMS: Readonly<Record<RuleHost, RuleHostForm>> = {
  claude: claudeCodeForm,
  codex: codexForm,
};

function formOf(host: RuleHost): RuleHostForm {
  if (!Object.hasOwn(FORMS, host)) {
    throw new Error(`rules cannot be read or written for ${host}`);
  }
  return FORMS[host];
}

/**
 * A host's instruction files to read.
 *
 * @beta
 */
export interface RuleReadInput {
  /** The host whose files these are. */
  readonly host: RuleHost;
  readonly scope: RuleScope;
  /**
   * The text of each file, keyed by its path with forward slashes, relative to the project's root or
   * the host's configuration directory. Include the files that instructions import; a file that is
   * neither an instruction file nor imported is ignored.
   */
  readonly files: Readonly<Record<string, string>>;
}

/**
 * The instructions in one host's files, independent of the host.
 *
 * @beta
 */
export interface RuleReadResult {
  /** The rules that could be read, in the order the host loads them. */
  readonly rules: readonly RuleDeclaration[];
  /** Problems in the files. A `hard` finding names a rule that could not be read. */
  readonly findings: readonly Finding[];
}

/**
 * Reads standing instructions from a host's own files. Follows what the host loads, which can be less
 * than what is there: Codex, for example, ignores an `AGENTS.md` beside an `AGENTS.override.md`.
 *
 * @beta
 */
export function readRules(input: RuleReadInput): RuleReadResult {
  const files = Object.fromEntries(
    Object.entries(input.files).map(([path, text]) => [posix.normalize(path), text]),
  );
  return formOf(input.host).read(files, input.scope);
}

/**
 * Rules to write for one host.
 *
 * @beta
 */
export interface RuleWriteInput {
  readonly host: RuleHost;
  readonly scope: RuleScope;
  readonly rules: readonly RuleDeclaration[];
  /**
   * What to do with a rule for certain files on a host that cannot load it for only those. `omit`,
   * the default, leaves it out. `state` always loads it, with a sentence that says which files it is
   * for.
   */
  readonly pathsFallback?: 'omit' | 'state' | undefined;
}

/**
 * The files that carry the rules on one host.
 *
 * @beta
 */
export interface RuleWriteResult {
  /**
   * The text of each file, keyed by path as in {@link RuleReadInput.files}. Each is the whole file:
   * whether to replace or merge with a file that exists is up to the caller. Imported files are not
   * included where the host loads them by itself.
   */
  readonly files: Readonly<Record<string, string>>;
  /** How each valid rule is delivered. */
  readonly outcomes: readonly FeatureOutcome[];
  readonly findings: readonly Finding[];
}

/**
 * Writes standing instructions as a host's own files. Writes nothing to disk.
 *
 * @beta
 */
export function writeRules(input: RuleWriteInput): RuleWriteResult {
  const { host, scope } = input;
  const grid = loadCapabilityGrid();
  const form = formOf(host);
  const hostId = hostForTarget(host) as HostId;

  const invalid: Finding[] = [];
  const names = new Set<string>();
  const placed: (PlacedRule & { omitted?: true })[] = [];

  for (const [index, rule] of input.rules.entries()) {
    const problem = ruleProblem(rule, scope);
    const subject = problem === undefined ? ruleSubject(rule) : `rule ${(index + 1).toString()}`;
    const key = JSON.stringify([rule.directory, rule.name]);
    const duplicate = rule.name !== undefined && names.has(key);
    if (problem !== undefined || duplicate) {
      invalid.push(
        finding(
          'hard',
          'rule-declaration-invalid',
          `${subject}: ${problem ?? 'another rule in the same directory has this name'}. The rule is left out.`,
        ),
      );
      continue;
    }
    names.add(key);

    const item = { rule, subject, fidelity: new Set<Departure>(), findings: [] as Finding[] };
    const omit = (reason: string, hint?: string) => {
      item.findings.push(finding('soft', 'rule-omitted', `${subject}: ${reason}`, hint));
      placed.push({ ...item, statePaths: false, omitted: true });
    };

    if (
      rule.personal === true &&
      ruleSupport(grid, hostId, 'personal')?.enabledByDefault !== true
    ) {
      omit(
        `${form.label} has no file for one person's own instructions in a project, so these are left out rather than put in a shared file.`,
        "To use them in every project, write them with the scope 'user'.",
      );
      continue;
    }
    const paths = ruleSupport(grid, hostId, 'path-scope');
    const statePaths =
      rule.paths !== undefined &&
      paths?.support.implementation !== 'native' &&
      !(host === 'codex' && hasNativePlace(rule, scope));
    if (statePaths) {
      const usable = paths?.support.implementation === 'projection';
      const chosen =
        input.pathsFallback === undefined
          ? paths?.enabledByDefault === true
          : input.pathsFallback === 'state';
      if (!usable || !chosen) {
        omit(
          `${form.label} cannot load a rule only for the files that match ${(rule.paths ?? []).map((pattern) => `\`${pattern}\``).join(', ')}, so it is left out.`,
          "Pass `pathsFallback: 'state'` to load it always, with a sentence that says which files it is for.",
        );
        continue;
      }
    }
    placed.push({ ...item, statePaths });
    if (statePaths) {
      item.fidelity.add('weaker');
      item.findings.push(
        finding(
          'soft',
          'rule-differs',
          `${subject}: ${form.label} always loads this rule. A sentence in it says which files it is for.`,
        ),
      );
    }
  }

  const files = form.write(
    placed.filter((item) => item.omitted !== true),
    scope,
  );
  const outcomes = placed.map((item): FeatureOutcome => {
    const common = { feature: 'rules.instructions', subject: item.subject, host: hostId };
    return item.omitted === true
      ? { ...common, implementation: 'unavailable', fidelity: ['omitted'], findings: item.findings }
      : {
          ...common,
          implementation: item.statePaths ? 'projection' : 'native',
          fidelity: [...item.fidelity],
          findings: item.findings,
        };
  });
  const findings = [...invalid, ...new Set(placed.flatMap((item) => item.findings))];
  return { files, outcomes, findings };
}
