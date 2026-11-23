/**
 * The audience a skill's author declares: who may invoke the skill, and which fallback to build on a
 * host that cannot hide an agent-only skill from users.
 *
 * The declaration is read from two keys in the source `SKILL.md` frontmatter:
 *
 * - `audience: user | agent | both` (default `both`): who may invoke the skill.
 * - `audience-fallback: omit | widen` (default `omit`): meaningful only with `audience: agent`, and
 *   chooses what is built on a host that cannot hide the skill from users. `omit` never widens: the
 *   skill is reached through the conditional-read projection where that is enabled for the host, and
 *   is omitted otherwise. `widen` selects the `agent-only-` prefix fallback, which signals the
 *   intended audience without enforcing it.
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
 * - `omit`: never widens. Where the conditional-read projection is enabled for the host, the skill
 *   is reached through it. Otherwise the skill is left out of that host's output, and the build
 *   warns, naming the skill and host. The default.
 * - `widen`: selects the `agent-only-` prefix fallback on a host that cannot hide the skill,
 *   including the build failures that fallback can raise (an overlong or colliding prefixed name).
 *   Users can still invoke the prefixed skill there, so that host's fidelity list includes
 *   `widened`.
 *
 * @public
 */
// TODO: whether `widen` or the conditional-read projection applies on a host where the projection
// is enabled is an open question in the unified model (section 9); `widen` must not be documented as
// taking precedence until that is settled.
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
 * `declaration` is absent when the audience is unrecognised, or when the audience is `agent` and the
 * fallback is unrecognised: the author's intent is then unknown, and guessing could widen the skill's
 * audience. An unrecognised fallback on any other audience is still a `hard` finding, but the
 * fallback has nothing to apply to, so the declared audience is returned. `soft` findings describe
 * keys that were ignored while the declaration itself is still usable.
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

/**
 * Renders an authored value for a diagnostic. Never throws: values are described by kind rather than
 * serialised, since parsed YAML can be cyclic (through an alias) or hold a `bigint`.
 */
function describeValue(value: unknown): string {
  if (typeof value === 'string') return `"${value}"`;
  if (value === null || value === undefined) return 'empty';
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'bigint') {
    return `${typeof value} ${String(value)}`;
  }
  if (Array.isArray(value)) return 'a list';
  if (typeof value === 'object') return 'a mapping';
  return `a ${typeof value}`;
}

/**
 * Reads the audience declaration from a skill's parsed frontmatter.
 *
 * A key that is absent takes its default. A key that is present must hold one of its allowed
 * values; anything else, including an empty value, is a `hard` finding, and the declaration is then
 * withheld as {@link SkillAudienceParseResult} describes. `audience-fallback` alongside an audience
 * other than `agent` is a `soft` finding: the fallback has nothing to apply to, so it is ignored and
 * the declared audience stands.
 *
 * Only the two audience keys are read, and `frontmatter` is not modified. Duplicate keys are the
 * caller's concern: the YAML parser rejects them before the frontmatter reaches this reader.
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
          `${AUDIENCE_KEY} is ${describeValue(rawAudience)}, which is not a recognised audience`,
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
          `${FALLBACK_KEY} is ${describeValue(rawFallback)}, which is not a recognised fallback`,
          `set ${FALLBACK_KEY} to one of ${FALLBACKS.join(', ')}, or remove it to use the default, omit`,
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
