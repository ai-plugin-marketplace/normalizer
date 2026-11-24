/**
 * The per-feature, per-host outcome report.
 *
 * For every feature an author states, and every host the plugin targets, the normalizer reports what
 * it built: how the host implements the feature, how faithfully that honours the author's intent, and
 * the findings that explain any loss. The record is the same for every feature in the model (skills
 * now, hooks later); only the feature identifier and the findings differ.
 *
 * @see ../docs/specs/unified-model.md section 4 (implementation and fidelity) and section 4.1 (host
 *   targeting)
 */

import type { Finding } from './findings.js';
import type { FidelityOutcome, Implementation } from './outcome.js';

/**
 * The outcome of projecting one authored feature onto one targeted host.
 *
 * A report holds one record per feature, subject and targeted host; hosts the plugin does not target
 * get no record. The union encodes the rule in section 4 that ties the two parts together: an
 * `unavailable` feature is always reported with the fidelity list `[omitted]`, and `omitted` appears
 * with no other implementation. For `native` and `projection`, `fidelity` lists every way the emitted
 * form departs from the author's intent, and an empty list means full fidelity.
 *
 * The identifiers in `feature` and `host` are plain strings until the capability grid defines them,
 * so this shape may still change.
 *
 * @beta
 */
export type FeatureOutcome =
  | {
      /** The model feature this outcome reports on. */
      readonly feature: string;
      /**
       * The authored item the feature belongs to, such as a skill's name. Where the feature
       * belongs to a part of an item, the part follows a `#`: a skill's frontmatter key is
       * `<skill>#<key>`, with the key as the author wrote it.
       */
      readonly subject: string;
      /** The targeted host this outcome applies to. */
      readonly host: string;
      /** Nothing in the host's output delivers the feature. */
      readonly implementation: Extract<Implementation, 'unavailable'>;
      /** Always `[omitted]` for an unavailable feature. */
      readonly fidelity: readonly ['omitted'];
      /** Inclusive minimum version needed by the emitted host setting, if any. */
      readonly requiredHostVersion?: string;
      /** Findings that explain the omission, such as a host with no agent-only control. */
      readonly findings: readonly Finding[];
    }
  | {
      /** The model feature this outcome reports on. */
      readonly feature: string;
      /**
       * The authored item the feature belongs to, such as a skill's name. Where the feature
       * belongs to a part of an item, the part follows a `#`: a skill's frontmatter key is
       * `<skill>#<key>`, with the key as the author wrote it.
       */
      readonly subject: string;
      /** The targeted host this outcome applies to. */
      readonly host: string;
      /** How the host delivers the feature. */
      readonly implementation: Exclude<Implementation, 'unavailable'>;
      /** Every departure from the author's intent; empty means full fidelity. */
      readonly fidelity: readonly Exclude<FidelityOutcome, 'omitted'>[];
      /** Inclusive minimum version needed by the emitted host setting, if any. */
      readonly requiredHostVersion?: string;
      /** Findings that explain each departure in `fidelity`; empty when fully faithful. */
      readonly findings: readonly Finding[];
    };
