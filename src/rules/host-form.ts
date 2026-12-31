/**
 * What each host's module provides, and what it reports while it works.
 */
import type { Finding, FindingCode } from '../findings.js';
import type { FidelityOutcome } from '../outcome.js';
import type { RuleDeclaration, RuleScope } from './model.js';

/** Instruction files by path, relative to the project's root or the host's configuration directory. */
export type RuleFiles = Readonly<Record<string, string>>;

/** Creates a finding. */
export function finding(
  severity: Finding['severity'],
  code: FindingCode,
  message: string,
  hint?: string,
): Finding {
  return { severity, code, message, ...(hint !== undefined && { hint }) };
}

/** A way a delivered rule can depart from what was asked for. */
export type Departure = Exclude<FidelityOutcome, 'omitted'>;

/** A rule on its way to a host's files. */
export interface PlacedRule {
  readonly rule: RuleDeclaration;
  readonly subject: string;
  readonly fidelity: Set<Departure>;
  readonly findings: Finding[];
  /** The glob patterns are stated in the text, because the host has no form for them. */
  readonly statePaths: boolean;
}

/** One host's instruction files. */
export interface RuleHostForm {
  /** How the host is named in a message. */
  readonly label: string;
  read(files: RuleFiles, scope: RuleScope): { rules: RuleDeclaration[]; findings: Finding[] };
  /** The files that hold `placed`. Differences are added to the rules they affect. */
  write(placed: readonly PlacedRule[], scope: RuleScope): Record<string, string>;
}

/** Records that a rule reaches the host with less effect than was asked for. */
export function weaken(placed: PlacedRule, message: string, hint?: string): void {
  placed.fidelity.add('weaker');
  placed.findings.push(finding('soft', 'rule-differs', message, hint));
}
