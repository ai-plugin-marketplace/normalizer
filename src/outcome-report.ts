/**
 * The per-feature, per-host outcome report.
 *
 * For every feature an author states, and every host the plugin targets, the normalizer reports what
 * it built: how the host implements the feature, how faithfully that honours the author's intent, and
 * the findings that explain any loss. The record is the same for every feature in the model (skills
 * now, hooks later); only the feature identifier and the findings differ.
 *
 * @see ../docs/specs/unified-model.md section 4 (outcomes) and section 4.1 (host targeting)
 */

import type { Finding } from './findings.js';
import type { FidelityOutcome, Implementation } from './outcome.js';

/**
 * The outcome of projecting one authored feature onto one targeted host.
 *
 * A report holds one record per feature, subject and targeted host; hosts the plugin does not target
 * get no record.
 *
 * @public
 */
export interface FeatureOutcome {
  /** The model feature, named as in the capability grid (for example `skills.audience`). */
  readonly feature: string;
  /** The authored item the feature belongs to, such as a skill's name. */
  readonly subject: string;
  /** The targeted host this outcome applies to. */
  readonly host: string;
  /** How the host realises the feature. */
  readonly implementation: Implementation;
  /**
   * Every way the emitted form departs from the author's intent on this host. Empty means full
   * fidelity.
   */
  readonly fidelity: readonly FidelityOutcome[];
  /**
   * Findings that explain each departure in `fidelity`, such as a skill omitted from a host that has
   * no agent-only control. Empty when the outcome is fully faithful.
   */
  readonly findings: readonly Finding[];
}
