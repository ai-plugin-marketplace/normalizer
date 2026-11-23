/**
 * Outcome vocabulary for projecting a portable feature onto a host.
 *
 * How a host implements a feature is kept separate from how faithfully the result honours the author's
 * intent: a projection can be fully faithful, and a native form can still be reported with a fidelity loss.
 *
 * @see ../docs/specs/unified-model.md section 4
 */

/**
 * How a host realises a feature: its own native form, a projection assembled from other host features,
 * or not at all.
 *
 * @public
 */
export type Implementation = 'native' | 'projection' | 'unavailable';

/**
 * The ways an emitted form departs from the author's intent, spelled as in the unified-model spec.
 * An empty list means full fidelity.
 *
 * @public
 */
export const FIDELITY_OUTCOMES = ['stricter', 'weaker', 'late', 'widened', 'omitted'] as const;

/**
 * One departure from the author's intent; see {@link FIDELITY_OUTCOMES}.
 *
 * @public
 */
export type FidelityOutcome = (typeof FIDELITY_OUTCOMES)[number];
