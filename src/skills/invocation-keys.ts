/**
 * The Claude Code invocation keys, `disable-model-invocation` and `user-invocable`: what each one
 * says about who may invoke a skill, and every way a hand-written one can disagree with what else
 * the author stated about the skill.
 *
 * {@link INVOCATION_KEYS} is the one statement of what the keys mean. The audience transform writes
 * them as Claude Code's native audience control, the frontmatter transform decides what other hosts
 * do with them, and both read the table rather than restating it.
 *
 * The `skill-audience-conflict` findings are all built here, so that each case's wording, and the
 * rule for which host reports it, live in one place:
 *
 * - {@link authoredInvocationConflicts}: keys that disagree with the declared audience, judged from
 *   the frontmatter as it stands for the host, on Claude Code and on the targets the unified model
 *   does not cover yet;
 * - {@link invocationKeyConflict}: what the frontmatter transform did with a key on another host the
 *   capability grid describes, where that leaves the key disagreeing with the declaration or with a
 *   hand-written `agents/openai.yaml`.
 *
 * Both run inside the transform that knows the case, so a conflict is reported in the report that
 * transform keeps, and is dropped with it when the skill is not part of the host's output.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 4.1 and 5.3
 * @see https://code.claude.com/docs/en/skills.md#control-who-invokes-a-skill
 * @see https://learn.chatgpt.com/docs/build-skills.md#optional-metadata
 */

import { isAlias } from 'yaml';

import type { HostId } from '../capability-grid/schema.js';
import type { Finding } from '../findings.js';
import type { SkillAudienceDeclaration } from './audience.js';
import { readClaudeCodeBoolean } from './claude-code-boolean.js';
import { CODEX_POLICY_FILE } from './codex-policy-file.js';
import { HOST_LABELS } from './model.js';
import type { AudienceHost, HostSkillDraft, ProjectionContext, SourceSkill } from './model.js';

/** An audience narrower than `both`, which one invocation key can restrict a skill to. */
type RestrictedAudience = 'user' | 'agent';

/** One Claude Code invocation key and what it says when it restricts a skill. */
export interface InvocationKey {
  /** The frontmatter key. */
  readonly key: string;
  /** The value that restricts the skill; the other boolean is Claude Code's default. */
  readonly restrictingValue: boolean;
  /** The audience the key restricts the skill to when it holds {@link restrictingValue}. */
  readonly restrictsTo: RestrictedAudience;
  /** Who the key then keeps from invoking the skill. */
  readonly keepsOut: RestrictedAudience;
}

/**
 * The Claude Code invocation keys, one per restricted audience. Each value is read as Claude Code
 * reads a boolean field ({@link readClaudeCodeBoolean}), so `yes`, `on`, `1` and a quoted `"true"`
 * state `true`.
 */
export const INVOCATION_KEYS: readonly InvocationKey[] = [
  {
    key: 'disable-model-invocation',
    restrictingValue: true,
    restrictsTo: 'user',
    keepsOut: 'agent',
  },
  { key: 'user-invocable', restrictingValue: false, restrictsTo: 'agent', keepsOut: 'user' },
];

/** The host that reads {@link INVOCATION_KEYS}. A hand-written key takes effect there only. */
export const INVOCATION_KEYS_HOST: HostId = 'claude-code';

/** The invocation key named `key`, if it is one. */
export function invocationKey(key: string): InvocationKey | undefined {
  return INVOCATION_KEYS.find((entry) => entry.key === key);
}

/** The invocation key that restricts a skill to `audience`. */
export function invocationKeyFor(audience: RestrictedAudience): InvocationKey {
  const entry = INVOCATION_KEYS.find((candidate) => candidate.restrictsTo === audience);
  if (entry === undefined) throw new Error(`No invocation key restricts a skill to ${audience}.`);
  return entry;
}

/** Whether a value node states the key's restricting value, as Claude Code reads it. */
function statesRestriction(entry: InvocationKey, value: unknown): boolean {
  return readClaudeCodeBoolean(value) === entry.restrictingValue;
}

/**
 * Whether a value node states Claude Code's default for the key, the value that restricts nothing.
 * A value that is not a boolean Claude Code documents states neither.
 */
export function statesDefault(entry: InvocationKey, value: unknown): boolean {
  return readClaudeCodeBoolean(value) === !entry.restrictingValue;
}

function conflict(plugin: string, prefix: string, message: string, hint: string): Finding {
  return {
    severity: 'soft',
    code: 'skill-audience-conflict',
    plugin,
    message: `${prefix}${message}`,
    hint,
  };
}

/**
 * Whether {@link authoredInvocationConflicts} can report anything about a skill with this
 * declaration on this host, and so whether it reads the skill's frontmatter as it stands there.
 */
export function readsAuthoredRestrictions(
  audienceHost: AudienceHost,
  declaration: SkillAudienceDeclaration | undefined,
  restrictingHostTargeted: boolean,
): boolean {
  if (declaration === undefined) return false;
  return audienceHost.kind === 'grid'
    ? audienceHost.id === INVOCATION_KEYS_HOST && declaration.audience !== 'both'
    : restrictingHostTargeted && declaration.audience === 'both';
}

/**
 * Reports, for one targeted host, hand-written invocation keys that disagree with the skill's
 * declared audience.
 *
 * A host key an author writes by hand stays in the skill wherever the host keeps it; the audience
 * transform projects the declared audience. Where a hand-written key restricts the skill
 * differently from the declaration, the audience outcome, which describes the declared audience,
 * would overstate what a host delivers. Reports are scoped to targeted hosts (spec section 4.1), so
 * each case belongs to the host where it has an effect:
 *
 * - On Claude Code: a key that restricts the skill to the other audience than the declared one.
 *   Both keys are then set there, and nobody can invoke the skill.
 * - On a target the unified model does not cover yet, and only when Claude Code is targeted too: a
 *   restricting key on a skill whose audience is `both`, stated or by default. Claude Code
 *   restricts the skill and this target does not, so a restriction the author wrote is not carried
 *   here (spec section 3). A plugin built for Claude Code alone uses the key as documented and
 *   gets no finding.
 *
 *   On another host the capability grid describes, nothing is reported here: the frontmatter
 *   transform knows from the grid whether that host carries the key in its own form or keeps it
 *   unread, and reports through {@link invocationKeyConflict}.
 *
 * The keys are read from the frontmatter as it stands for the host, since an earlier transform may
 * have changed what one resolves to. A key is counted only when it states its restricting value.
 * A skill whose declaration cannot be used is reported by the declaration's reader instead.
 */
export function authoredInvocationConflicts(
  draft: HostSkillDraft,
  context: ProjectionContext,
): Finding[] {
  const { source: skill } = draft;
  const { declaration } = skill;
  const { host: audienceHost, plugin, restrictingHostTargeted } = context;
  if (
    declaration === undefined ||
    !readsAuthoredRestrictions(audienceHost, declaration, restrictingHostTargeted)
  ) {
    return [];
  }
  const frontmatter = draft.frontmatter ?? skill.file.frontmatter;
  /** The key's value node, following an alias, so that its spelling can be read. */
  const valueNode = (key: string): unknown => {
    if (frontmatter === undefined) return undefined;
    const node: unknown = frontmatter.get(key, true);
    return isAlias(node) ? node.resolve(frontmatter) : node;
  };
  const restrictingLabel = HOST_LABELS[INVOCATION_KEYS_HOST];
  const onRestrictingHost = audienceHost.kind === 'grid';
  const label = audienceHost.kind === 'grid' ? HOST_LABELS[audienceHost.id] : audienceHost.label;
  const prefix = `skill "${skill.name}" on ${label}: `;

  const findings: Finding[] = [];
  for (const entry of INVOCATION_KEYS) {
    const { key, restrictingValue, restrictsTo } = entry;
    if (!statesRestriction(entry, valueNode(key)) || declaration.audience === restrictsTo) {
      continue;
    }
    const stated = `${key}: ${String(restrictingValue)}`;
    findings.push(
      onRestrictingHost
        ? conflict(
            plugin,
            prefix,
            `${stated} restricts the skill to the ${restrictsTo}, but its declared audience is ${declaration.audience}; neither the user nor the agent can then invoke it there`,
            `remove ${stated}, or change audience to match it`,
          )
        : conflict(
            plugin,
            prefix,
            `${stated} restricts the skill to the ${restrictsTo} on ${restrictingLabel}, but not on ${label}, where it is emitted for both the user and the agent`,
            `replace ${stated} with audience: ${restrictsTo} to restrict the skill on every host that can`,
          ),
    );
  }
  return findings;
}

/**
 * What the frontmatter transform did with a restricting invocation key on a host the capability
 * grid describes, other than {@link INVOCATION_KEYS_HOST}.
 *
 * - `unread`: the host keeps the key but does not read it, and builds the skill from its declared
 *   audience instead.
 * - `codex-policy-written`: the key was carried to `agents/openai.yaml` beside the skill as
 *   `policy.allow_implicit_invocation: false`.
 * - `codex-policy-file-wins`: the key was kept as written, because the hand-written file at
 *   `policyPath` states `policy.allow_implicit_invocation: true`, which is the statement about the
 *   host.
 */
export type InvocationKeyFate =
  | { readonly kind: 'unread' }
  | { readonly kind: 'codex-policy-written' }
  | { readonly kind: 'codex-policy-file-wins'; readonly policyPath: string };

/**
 * The conflict, if any, that what became of a restricting invocation key on a grid host leaves
 * behind: a key that restricts the skill to the other audience than a declared restricted one, or
 * one a hand-written policy file overrides.
 */
export function invocationKeyConflict(
  skill: SourceSkill,
  declaration: SkillAudienceDeclaration,
  entry: InvocationKey,
  fate: InvocationKeyFate,
  host: HostId,
  plugin: string,
): Finding | undefined {
  const { key, restrictsTo, keepsOut } = entry;
  const { audience } = declaration;
  const label = HOST_LABELS[host];
  const prefix = `skill "${skill.name}" on ${label}: `;
  if (fate.kind === 'codex-policy-file-wins') {
    return conflict(
      plugin,
      prefix,
      `the frontmatter key "${key}" keeps the ${keepsOut} from invoking the skill, but ${fate.policyPath} states policy.allow_implicit_invocation: true; the file is the statement about ${label} and is kept as written, so the ${keepsOut} can invoke the skill there`,
      `remove policy.allow_implicit_invocation from ${fate.policyPath} to have "${key}" apply on ${label}, or declare audience: ${restrictsTo}`,
    );
  }
  if (audience === 'both' || audience === restrictsTo) return undefined;
  const hint = `remove "${key}", or change audience to match it`;
  return fate.kind === 'unread'
    ? conflict(
        plugin,
        prefix,
        `the frontmatter key "${key}" keeps the ${keepsOut} from invoking the skill, but its declared audience is ${audience}; ${label} does not read the key, so the declared audience is what applies there and the ${keepsOut} is not kept out by it`,
        hint,
      )
    : conflict(
        plugin,
        prefix,
        `the frontmatter key "${key}" is carried to ${CODEX_POLICY_FILE} beside the skill as policy.allow_implicit_invocation: false, which keeps the ${keepsOut} from invoking the skill, but its declared audience is ${audience}; only the ${restrictsTo} can then invoke it there`,
        hint,
      );
}
