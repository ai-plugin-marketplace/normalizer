/**
 * The audience a skill's author declares: who may invoke the skill, and which fallback to build on a
 * host that cannot hide an agent-only skill from users.
 *
 * The declaration is read from two keys in the source `SKILL.md` frontmatter:
 *
 * - `audience: user | agent | both` (default `both`): who may invoke the skill.
 * - `audience-fallback: omit | widen` (default `omit`): meaningful only with `audience: agent`.
 *   `omit` leaves the skill out of a host that cannot hide it; `widen` keeps it there under the
 *   `agent-only-` prefix, which signals the intended audience without enforcing it.
 *
 * These keys belong to the authored source, not to any host. This module only interprets them; it
 * reads no other frontmatter key and changes nothing. Projecting the declaration onto each host, and
 * removing both keys from every host's emitted frontmatter, is the job of the audience transform.
 *
 * @see ../../docs/specs/unified-model.md section 5.1 (audience) and section 5.3 (non-floor frontmatter)
 */

import type { Finding } from '../findings.js';

/** Frontmatter key that states who may invoke a skill. */
const AUDIENCE_KEY = 'audience';

/** Frontmatter key that selects the fallback for an agent-only skill on a host that cannot hide it. */
const FALLBACK_KEY = 'audience-fallback';

/**
 * Who may invoke a skill.
 *
 * - `user`: only the user, by naming the skill; the agent must not invoke it on its own.
 * - `agent`: only the agent; the skill is hidden from the user's invocation surface.
 * - `both`: the user and the agent. This is the default when a skill states no audience.
 *
 * @public
 */
export type SkillAudience = 'user' | 'agent' | 'both';

/**
 * What to build for an agent-only skill on a host that cannot hide it from users.
 *
 * - `omit`: leave the skill out of that host's output and warn, naming the skill and host. The
 *   default, because an absent skill is the safe direction.
 * - `widen`: keep the skill on that host with the `agent-only-` prefix. Users can still invoke it
 *   there, so the outcome is reported as widened.
 *
 * @public
 */
export type SkillAudienceFallback = 'omit' | 'widen';

/**
 * A skill's audience declaration after defaults are applied.
 *
 * The fallback exists only for the `agent` audience, since it answers a question no other audience
 * raises; the union makes a fallback on any other audience unrepresentable.
 *
 * @public
 */
export type SkillAudienceDeclaration =
  | { readonly audience: 'user' | 'both' }
  | { readonly audience: 'agent'; readonly fallback: SkillAudienceFallback };

/** Identifies the skill whose frontmatter is being read, so findings can name it. */
export interface SkillAudienceContext {
  /** The skill's name. */
  readonly skill: string;
  /** The plugin that contains the skill, when known. */
  readonly plugin?: string;
}

/**
 * The result of reading a skill's audience declaration.
 *
 * `declaration` is absent exactly when a `hard` finding was reported: an unrecognised value leaves
 * the author's intent unknown, and guessing could widen the skill's audience. `soft` findings
 * describe keys that were ignored while the declaration itself is still usable.
 */
export interface SkillAudienceParseResult {
  readonly declaration: SkillAudienceDeclaration | undefined;
  readonly findings: readonly Finding[];
}

const AUDIENCES: readonly SkillAudience[] = ['user', 'agent', 'both'];
const FALLBACKS: readonly SkillAudienceFallback[] = ['omit', 'widen'];

function isOneOf<T extends string>(allowed: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

/** Renders an authored value for a diagnostic, keeping non-string values recognisable. */
function describeValue(value: unknown): string {
  if (typeof value === 'string') return `"${value}"`;
  // `JSON.stringify` yields undefined for values JSON cannot represent, such as `undefined` itself.
  const json = JSON.stringify(value) as string | undefined;
  return json ?? String(value);
}

/**
 * Reads the audience declaration from a skill's parsed frontmatter.
 *
 * A key that is absent takes its default. A key that is present must hold one of its allowed
 * values; anything else, including an empty value, is a `hard` finding and yields no declaration.
 * `audience-fallback` alongside an audience other than `agent` is a `soft` finding: the fallback
 * has nothing to apply to, so it is ignored and the declared audience stands.
 *
 * Only the two audience keys are read, and `frontmatter` is not modified.
 */
export function parseSkillAudienceDeclaration(
  frontmatter: Readonly<Record<string, unknown>>,
  context: SkillAudienceContext,
): SkillAudienceParseResult {
  const findings: Finding[] = [];
  const finding = (severity: Finding['severity'], message: string, hint: string): Finding => ({
    severity,
    code: 'skill-audience-invalid',
    ...(context.plugin !== undefined ? { plugin: context.plugin } : {}),
    message: `skill "${context.skill}": ${message}`,
    hint,
  });

  const hasAudience = Object.hasOwn(frontmatter, AUDIENCE_KEY);
  const hasFallback = Object.hasOwn(frontmatter, FALLBACK_KEY);
  const rawAudience = frontmatter[AUDIENCE_KEY];
  const rawFallback = frontmatter[FALLBACK_KEY];

  let audience: SkillAudience | undefined = 'both';
  if (hasAudience) {
    if (isOneOf(AUDIENCES, rawAudience)) {
      audience = rawAudience;
    } else {
      audience = undefined;
      findings.push(
        finding(
          'hard',
          `${AUDIENCE_KEY} ${describeValue(rawAudience)} is not a recognised audience`,
          `set ${AUDIENCE_KEY} to one of ${AUDIENCES.join(', ')}, or remove it to allow both`,
        ),
      );
    }
  }

  let fallback: SkillAudienceFallback | undefined = 'omit';
  if (hasFallback) {
    if (isOneOf(FALLBACKS, rawFallback)) {
      fallback = rawFallback;
    } else {
      fallback = undefined;
      findings.push(
        finding(
          'hard',
          `${FALLBACK_KEY} ${describeValue(rawFallback)} is not a recognised fallback`,
          `set ${FALLBACK_KEY} to one of ${FALLBACKS.join(', ')}, or remove it to omit the skill where it cannot be hidden`,
        ),
      );
    }
    if (audience !== undefined && audience !== 'agent') {
      findings.push(
        finding(
          'soft',
          `${FALLBACK_KEY} applies only to ${AUDIENCE_KEY}: agent and is ignored for audience "${audience}"`,
          `remove ${FALLBACK_KEY}, or set ${AUDIENCE_KEY}: agent if the skill is meant for the agent only`,
        ),
      );
    }
  }

  if (audience === undefined) return { declaration: undefined, findings };
  if (audience !== 'agent') return { declaration: { audience }, findings };
  if (fallback === undefined) return { declaration: undefined, findings };
  return { declaration: { audience, fallback }, findings };
}
