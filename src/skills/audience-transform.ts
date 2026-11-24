/**
 * The audience transform: carries each skill's declared audience to one host.
 *
 * For a host the capability grid describes, the transform asks the grid how that host supports the
 * declared audience for a skill installed with a plugin, and builds what the answer calls for:
 *
 * - a `native` answer that is enabled by default: the host's own control (a frontmatter key, or a
 *   policy file beside the skill);
 * - an `unavailable` answer, or a native one that a failed evaluation turns off by default (with a
 *   warning naming the evaluation): the skill is left out of that host with a warning, or, for an
 *   agent-only skill whose author chose `audience-fallback: widen`, kept under the `agent-only-`
 *   prefix.
 *
 * Whether a host supports an audience is never decided here: it is read from the grid. What this
 * module does own is how each native control is written, since the grid describes a control in
 * prose only, and the rules of the prefix fallback.
 *
 * For a host the unified model does not cover yet, nothing can enforce an audience, so a restricted
 * skill, or one whose declaration cannot be used, is left out with a warning, and every other skill
 * only loses the two source keys. Those hosts are re-expressed against the model later; no outcome
 * is reported for them. Vercel Skills is the one exception: it installs from the authored source,
 * where a skill cannot be left out, so the skill is kept with a warning that its restriction cannot
 * be honoured there.
 *
 * Only the declared audience is decided here. What a host does with the other frontmatter keys an
 * author writes, such as `disable-model-invocation`, belongs to the frontmatter transform, which
 * runs first: the skills this transform receives may already carry its edits, and the files written
 * here hold both. A hand-written key that disagrees with the declaration is reported.
 *
 * The transform is pure: it takes parsed skills and returns the changes, outcomes and findings for
 * one host. Reading the plugin from disk belongs to the caller.
 *
 * TODO: a renamed or left-out skill may still be named in other skills' text and in relative paths
 * such as `../review/scripts/check.sh`. Rendering invocation references per host and reporting
 * broken ones is unified model section 5.2, whose marker syntax is not decided yet; until then a
 * host's output can hold references to a skill that is renamed or absent there.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 4, 4.2, 4.3, 5.1, 5.3, 7 and 9
 * @see ../../docs/capability-grid.md
 * @see https://code.claude.com/docs/en/skills.md#control-who-invokes-a-skill
 * @see https://learn.chatgpt.com/docs/build-skills.md#optional-metadata
 */

import { isAlias, isMap, isScalar, parseDocument } from 'yaml';

import { skillSupport } from '../capability-grid/lookup.js';
import type { SkillFeature } from '../capability-grid/lookup.js';
import type { EvaluationEvidence, Grid, HostId, SkillScope } from '../capability-grid/schema.js';
import type { Finding } from '../findings.js';
import type { HostFileChange } from '../host-file-change.js';
import type { FeatureOutcome } from '../outcome-report.js';
import type { FidelityOutcome } from '../outcome.js';
import type { SkillAudienceDeclaration, SkillAudienceFallback } from './audience.js';
import { readClaudeCodeBoolean } from './claude-code-boolean.js';
import { removeFrontmatterKey, renderSkillFile } from './skill-file.js';
import type { SkillFile } from './skill-file.js';

/** The feature identifier under which audience outcomes are reported. */
const SKILL_AUDIENCE_FEATURE = 'skills.audience';

/** The source-only frontmatter keys, removed from every host's output (spec section 5.3). */
export const SOURCE_KEYS = ['audience', 'audience-fallback'] as const;

/**
 * The scope every lookup uses. This package emits plugins, so a skill it emits is always one
 * installed with a plugin; some host facts differ for a skill that lives in a project.
 */
export const EMITTED_SKILL_SCOPE: SkillScope = 'plugin';

/** The prefix a widened agent-only skill is emitted under, for its name and its directory. */
const AGENT_ONLY_PREFIX = 'agent-only-';

/** The longest skill name a host accepts (spec section 5.1). */
const MAX_SKILL_NAME_LENGTH = 64;

/** Skill name grammar: lowercase letters and digits, in groups joined by single hyphens. */
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * How the prefix fallback is reported: a projection whose fidelity list is `[widened]`, as spec
 * section 4 reports every restriction the author chose to widen. The author's
 * `audience-fallback: widen` is the opt-in that spec section 3 requires, so the prefix needs no
 * evaluation; the evidence gate applies only to projections that emulate a feature.
 */
const PREFIX_FALLBACK_REPORT = {
  implementation: 'projection',
  fidelity: ['widened'],
} as const satisfies Pick<FeatureOutcome, 'implementation' | 'fidelity'>;

/** How each host is named in a diagnostic. */
export const HOST_LABELS: Readonly<Record<HostId, string>> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'claude-ai-chat': 'Claude.ai Chat',
  'claude-ai-cowork': 'Claude.ai Cowork',
};

/**
 * How a host's native audience control is written.
 *
 * - `frontmatter`: a key in the skill's own `SKILL.md`.
 * - `codex-policy-file`: `agents/openai.yaml` beside the skill, with
 *   `policy.allow_implicit_invocation: false`.
 */
type NativeControl =
  | { readonly kind: 'frontmatter'; readonly key: string; readonly value: boolean }
  | { readonly kind: 'codex-policy-file' };

/**
 * The native control for each restricted audience on each host that documents one. This table says
 * only how a control is written; whether the host has it is the grid's answer. Audience `both` is
 * every host's default and needs no control. A `native` grid answer with no entry here means the
 * grid and this table have drifted apart, which is reported as an error rather than emitted wrong.
 */
const NATIVE_CONTROLS: Readonly<
  Record<HostId, Partial<Record<'userOnly' | 'agentOnly', NativeControl>>>
> = {
  'claude-code': {
    userOnly: { kind: 'frontmatter', key: 'disable-model-invocation', value: true },
    agentOnly: { kind: 'frontmatter', key: 'user-invocable', value: false },
  },
  codex: { userOnly: { kind: 'codex-policy-file' } },
  'claude-ai-chat': {},
  'claude-ai-cowork': {},
};

/** The UTF-8 byte-order mark, as it appears at the start of decoded text. */
const BOM = '\uFEFF';

/** The path, inside a skill's directory, of the Codex file that carries the invocation policy. */
export const CODEX_POLICY_FILE = 'agents/openai.yaml';

type AudienceFeature = Extract<SkillFeature, 'userOnly' | 'agentOnly' | 'both'>;

const AUDIENCE_FEATURES: Readonly<Record<SkillAudienceDeclaration['audience'], AudienceFeature>> = {
  user: 'userOnly',
  agent: 'agentOnly',
  both: 'both',
};

const AUDIENCE_PHRASES: Readonly<Record<AudienceFeature, string>> = {
  userOnly: 'a user-only skill',
  agentOnly: 'an agent-only skill',
  both: 'a skill for both the user and the agent',
};

/**
 * What the build does with one skill's audience on one host.
 *
 * - `native`: emit the host's own form. `control` is absent when the host needs nothing written
 *   (audience `both`). `fidelity` is the grid's statement of how that form departs from the intent.
 * - `omit`: leave the skill out of the host's output.
 * - `prefix`: keep the skill under the `agent-only-` prefix.
 * - `conditional-read`: reach the agent-only skill through the conditional-read projection, which
 *   the grid enables for the host. `mechanism` is the grid's description of the projection.
 *
 * `refuted`, on every kind but `native`, is set when the host has a native form for the audience but
 * the grid records failed evaluations of it, so it is not used by default and the skill is handled
 * as on a host without one. `mechanism` then describes what the decision builds, never the refuted
 * form, which `refuted` describes.
 */
export type AudienceDecision =
  | {
      readonly kind: 'native';
      readonly control: NativeControl | undefined;
      readonly fidelity: readonly Exclude<FidelityOutcome, 'omitted'>[];
      /** The grid's description of the host's form. */
      readonly mechanism: string;
    }
  | {
      readonly kind: 'omit';
      /** The grid's description of the host's form, or of why it cannot honour the audience. */
      readonly mechanism: string;
      readonly refuted?: RefutedNativeForm;
    }
  | {
      readonly kind: 'prefix';
      readonly mechanism: string;
      readonly refuted?: RefutedNativeForm;
    }
  | {
      readonly kind: 'conditional-read';
      readonly mechanism: string;
      readonly refuted?: RefutedNativeForm;
    };

/** A host's native form that the grid's evidence refutes: what the form is, and what failed. */
interface RefutedNativeForm {
  /** The grid's description of the native form that is not used. */
  readonly mechanism: string;
  /** The failed evaluations of it, in the order the grid cites them. */
  readonly evaluations: readonly EvaluationEvidence[];
}

/**
 * Chooses what an agent-only skill gets on a host that cannot hide it. This is the single place
 * where the author's fallback meets the conditional-read projection (spec section 5.1).
 *
 * Where the grid enables the conditional-read projection for the host, by default once verified,
 * the projection is used whatever the fallback: `widen` replaces omission only. Otherwise `omit`
 * leaves the skill out and `widen` selects the `agent-only-` prefix.
 */
export function resolveAgentOnlyFallback(
  fallback: SkillAudienceFallback,
  conditionalReadEnabled: boolean,
): 'conditional-read' | 'omit' | 'prefix' {
  if (conditionalReadEnabled) return 'conditional-read';
  return fallback === 'widen' ? 'prefix' : 'omit';
}

/**
 * Decides what to build for one declared audience on one host, from the grid alone.
 *
 * A host form the grid marks as needing the author's choice is treated as not available by default,
 * since no declaration exists to make that choice. So is a native form with a failed evaluation in
 * its evidence; the decision then names those evaluations. The grid records no projection for an
 * audience today; one would need building here first, so it is reported as an error rather than
 * ignored.
 */
export function decideAudience(
  grid: Grid,
  host: HostId,
  declaration: SkillAudienceDeclaration,
): AudienceDecision {
  const feature = AUDIENCE_FEATURES[declaration.audience];
  const { support, enabledByDefault, failedEvaluations } = skillSupport(
    grid,
    host,
    feature,
    EMITTED_SKILL_SCOPE,
  );
  const { mechanism } = support;
  const refuted =
    support.implementation === 'native' && failedEvaluations.length > 0
      ? { refuted: { mechanism, evaluations: failedEvaluations } }
      : {};

  if (support.implementation === 'projection') {
    throw new Error(
      `The capability grid records a projection for ${AUDIENCE_PHRASES[feature]} on ` +
        `${HOST_LABELS[host]}, which this package cannot build.`,
    );
  }

  if (support.implementation === 'native' && enabledByDefault) {
    const control = feature === 'both' ? undefined : NATIVE_CONTROLS[host][feature];
    if (feature !== 'both' && control === undefined) {
      throw new Error(
        `The capability grid records a native form for ${AUDIENCE_PHRASES[feature]} on ` +
          `${HOST_LABELS[host]}, but this package does not know how to write it.`,
      );
    }
    return {
      kind: 'native',
      control,
      // The grid's schema keeps `omitted` off every native statement.
      fidelity: support.fidelity.filter((item) => item !== 'omitted'),
      mechanism,
    };
  }

  if (declaration.audience !== 'agent') {
    // No fallback other than omission can be declared for these audiences (spec section 5.1).
    return { kind: 'omit', mechanism, ...refuted };
  }

  const conditionalRead = skillSupport(grid, host, 'conditionalRead', EMITTED_SKILL_SCOPE);
  const fallback = resolveAgentOnlyFallback(declaration.fallback, conditionalRead.enabledByDefault);
  return fallback === 'conditional-read'
    ? { kind: fallback, mechanism: conditionalRead.support.mechanism, ...refuted }
    : { kind: fallback, mechanism, ...refuted };
}

/**
 * What a `native-form-refuted` finding tells the author happens instead, by the decision the build
 * took: the fallback where it applies, or the conditional-read projection where that wins.
 */
const REFUTED_HINTS: Readonly<
  Record<Exclude<AudienceDecision['kind'], 'native'>, (label: string) => string>
> = {
  omit: (label) =>
    `the skill is left out of ${label} instead; confirm the plugin still works there without it`,
  prefix: (label) =>
    `the skill is kept on ${label} under the "${AGENT_ONLY_PREFIX}" prefix instead, as its audience-fallback: widen chooses`,
  'conditional-read': (label) =>
    `the conditional-read projection applies on ${label} instead of the skill's audience-fallback; see the accompanying error`,
};

/** The grid statement a declared audience is read from, as a diagnostic names it. */
function gridStatement(declaration: SkillAudienceDeclaration): string {
  return `skills.audience.${AUDIENCE_FEATURES[declaration.audience]}, ${EMITTED_SKILL_SCOPE} scope`;
}

/** How one evaluation is named in a diagnostic: its manifest, arm, host version and model. */
function describeEvaluation(evaluation: EvaluationEvidence): string {
  const arm = evaluation.arm === undefined ? '' : `, arm ${evaluation.arm}`;
  return `${evaluation.ref}${arm} (host version ${evaluation.hostVersion}, model ${evaluation.model}, ${evaluation.date})`;
}

/**
 * A skill's existing `agents/openai.yaml`, as far as the reader could establish it.
 *
 * - `absent`: there is none, and one can be generated at that path.
 * - `file`: a regular file inside the plugin, with its text. `edited` is set once a transform has
 *   changed that text, or has created the file, in memory: the text then differs from what is on
 *   disk and has to be written.
 * - `unusable`: something is at or on the way to that path that cannot be edited or replaced
 *   safely (a directory, a link, an unreadable file); `problem` completes the sentence
 *   "`<path>` ...".
 */
export type CodexPolicyFileSource =
  | { readonly kind: 'absent' }
  | { readonly kind: 'file'; readonly content: string; readonly edited?: boolean }
  | { readonly kind: 'unusable'; readonly problem: string };

/** One authored skill, as the transform needs it. */
export interface SourceSkill {
  /** The skill's directory, relative to the plugin's root, such as `skills/release-notes`. */
  readonly dir: string;
  /**
   * The skill's name: its frontmatter `name`, or its directory's name when that is missing.
   * Whether the name matches the directory is the host validators' concern, not the transform's.
   */
  readonly name: string;
  /** The parsed `SKILL.md`. */
  readonly file: SkillFile;
  /**
   * Whether `file` differs from the `SKILL.md` on disk because an earlier transform edited it for
   * this host, so that it has to be written even when the audience changes nothing in it.
   */
  readonly fileEdited?: boolean;
  /** The declared audience, or `undefined` when the declaration cannot be used as written. */
  readonly declaration: SkillAudienceDeclaration | undefined;
  /** The skill's existing `agents/openai.yaml`. */
  readonly codexPolicyFile: CodexPolicyFileSource;
  /**
   * Set when an earlier transform found that the skill cannot be part of this host's output: the
   * `hard` findings that say why. The audience transform then leaves the skill out and reports it
   * as left out with these findings, as it does for a failure of its own.
   */
  readonly leftOutFindings?: readonly Finding[];
}

/** The host a projection is for, as the audience transform needs to know it. */
export type AudienceHost =
  | {
      /** A host the capability grid describes. */
      readonly kind: 'grid';
      readonly id: HostId;
    }
  | {
      /**
       * A host the unified model does not cover yet (spec section 4.2), whose output is built from
       * the plugin, so a skill can be left out of it.
       */
      readonly kind: 'uncovered';
      /** How the host is named in a diagnostic. */
      readonly label: string;
    }
  | {
      /**
       * A host the unified model does not cover yet that installs a plugin's skills by scanning its
       * authored source rather than a built output. Nothing a build leaves out stays out there, so
       * a restricted skill is kept and reported instead; see {@link projectOntoSourceInstalledHost}.
       */
      readonly kind: 'source-installed';
      /** How the host is named in a diagnostic. */
      readonly label: string;
      /** The recorded gap that makes omission impossible there, as a sentence for diagnostics. */
      readonly gap: string;
    };

/** What the audience transform produced for one host. */
export interface HostAudienceResult {
  readonly changes: readonly HostFileChange[];
  readonly outcomes: readonly FeatureOutcome[];
  readonly findings: readonly Finding[];
  /** The directories of the skills that are not part of this host's output. */
  readonly leftOut: readonly string[];
}

/** What is built for one skill on one host, before names are checked against each other. */
interface SkillPlan {
  readonly skill: SourceSkill;
  /** Whether the skill is part of the host's output. */
  emitted: boolean;
  /** The name the skill has in the host's output. */
  readonly outputName: string;
  /** Whether the skill is kept under the `agent-only-` prefix. */
  readonly prefixed: boolean;
  readonly frontmatterKey?: { readonly key: string; readonly value: boolean };
  /** New content for `agents/openai.yaml`, when it has to be written. */
  policyFileContent?: string;
  outcome?: FeatureOutcome;
}

/**
 * A path segment as a case-insensitive, normalisation-insensitive file system sees it. The default
 * file systems on macOS and Windows treat names that differ only in letter case as one entry, and
 * APFS also ignores differences in Unicode normalisation, so two names are compared through this
 * fold wherever one must not land on the other.
 */
function foldPath(segment: string): string {
  return segment.normalize('NFC').toLowerCase();
}

/** Whether two path segments name the same entry on some supported file system. */
function samePath(left: string, right: string): boolean {
  return foldPath(left) === foldPath(right);
}

function baseName(dir: string): string {
  return dir.slice(dir.lastIndexOf('/') + 1);
}

function parentDir(dir: string): string {
  return dir.slice(0, dir.lastIndexOf('/') + 1);
}

/**
 * A copy of the skill's `SKILL.md` without the source keys, with any further edits applied.
 *
 * @throws If the frontmatter cannot be written without the source keys, for example when another
 *   key refers to an anchor set on one of them. The reader of the plugin's skills calls this once
 *   per skill and reports the failure, so the transform never meets it.
 */
export function renderHostSkillFile(
  skill: Pick<SourceSkill, 'file'>,
  edits: { readonly name?: string; readonly key?: { key: string; value: boolean } } = {},
): string {
  const { frontmatter } = skill.file;
  if (frontmatter === undefined) return renderSkillFile(skill.file);
  const copy = frontmatter.clone();
  for (const key of SOURCE_KEYS) removeFrontmatterKey(copy, key);
  if (edits.name !== undefined) copy.set('name', edits.name);
  if (edits.key !== undefined) copy.set(edits.key.key, edits.key.value);
  return renderSkillFile({ ...skill.file, frontmatter: copy });
}

/** Whether the skill's frontmatter states either source key. */
function statesSourceKey(skill: SourceSkill): boolean {
  const { frontmatter } = skill.file;
  return frontmatter !== undefined && SOURCE_KEYS.some((key) => frontmatter.has(key));
}

/**
 * The content of `agents/openai.yaml` with implicit invocation turned off, keeping whatever else
 * an existing file states, its line endings and its byte-order mark. Returns `undefined` when the
 * existing file already says so, and a problem when the existing file cannot be edited safely. A
 * `policy` key with no value is an empty mapping waiting to be filled.
 */
export function codexPolicyFileContent(
  existing: string | undefined,
): { readonly content: string | undefined } | { readonly problem: string } {
  const text = existing ?? '';
  const bom = text.startsWith(BOM);
  const document = parseDocument(bom ? text.slice(BOM.length) : text);
  const firstError = document.errors[0];
  if (firstError !== undefined) {
    // The library's message continues with the offending lines and a caret under the position;
    // only its first line reads as part of a sentence.
    const firstLine = (firstError.message.split('\n')[0] ?? '').replace(/:\s*$/, '');
    return { problem: `is not valid YAML: ${firstLine}` };
  }
  if (document.contents !== null && !isMap(document.contents)) {
    return { problem: 'does not hold a mapping of keys at its top level' };
  }
  const policy: unknown = document.get('policy', true);
  if (isScalar(policy) && policy.value === null) {
    document.delete('policy');
  } else if (policy !== undefined && !isMap(policy)) {
    return { problem: 'does not hold a mapping at `policy`' };
  }
  if (document.getIn(['policy', 'allow_implicit_invocation']) === false) {
    return { content: undefined };
  }
  document.setIn(['policy', 'allow_implicit_invocation'], false);
  const content = document.toString({ lineWidth: 0 });
  return {
    content:
      (bom ? BOM : '') +
      (existing?.includes('\r\n') === true ? content.replaceAll('\n', '\r\n') : content),
  };
}

/**
 * Whether an existing `agents/openai.yaml` states `policy.allow_implicit_invocation` itself, and
 * with which value. `undefined` when it does not state it, states something other than a boolean,
 * or cannot be read; {@link codexPolicyFileContent} reports what is wrong with such a file.
 */
export function statedImplicitInvocation(existing: string): boolean | undefined {
  const document = parseDocument(existing.startsWith(BOM) ? existing.slice(BOM.length) : existing);
  if (document.errors.length > 0 || !isMap(document.contents)) return undefined;
  if (!isMap(document.get('policy', true))) return undefined;
  // Codex's reader resolves an alias, so a value given through one is a statement too.
  const node: unknown = document.getIn(['policy', 'allow_implicit_invocation'], true);
  const resolved = isAlias(node) ? node.resolve(document) : node;
  const stated: unknown = isScalar(resolved) ? resolved.value : undefined;
  return typeof stated === 'boolean' ? stated : undefined;
}

/**
 * The host whose own frontmatter keys {@link AUTHORED_RESTRICTIONS} lists. A hand-written key takes
 * effect there and, being passed through unchanged, nowhere else.
 */
export const AUTHORED_RESTRICTIONS_HOST: HostId = 'claude-code';

/**
 * The Claude Code frontmatter keys an author may have written by hand, and the audience each one
 * restricts a skill to when it holds the given value.
 *
 * A value is read as Claude Code reads a boolean field ({@link readClaudeCodeBoolean}), so `yes`,
 * `on`, `1` and a quoted `"true"` restrict as `true` does. A value Claude Code does not document
 * as a boolean is not treated as a restriction here.
 */
const AUTHORED_RESTRICTIONS = [
  { key: 'disable-model-invocation', value: true, restrictsTo: 'user' },
  { key: 'user-invocable', value: false, restrictsTo: 'agent' },
] as const;

/**
 * Reports, for one targeted host, hand-written Claude Code invocation keys that disagree with the
 * skill's declared audience.
 *
 * A host key an author writes by hand stays in the skill wherever the host keeps it; this transform
 * projects the declared audience. Where a hand-written key restricts the skill differently from the
 * declaration, the audience outcome, which describes the declared audience, would overstate what a
 * host delivers.
 * Reports are scoped to targeted hosts (spec section 4.1), so each case belongs to the host where
 * it has an effect:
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
 *   unread, and reports the second case for every restricting key.
 *
 * Findings are `soft`. A skill whose declaration cannot be used is reported by the declaration's
 * reader instead.
 */
function authoredRestrictionFindings(
  skill: SourceSkill,
  audienceHost: AudienceHost,
  restrictingHostTargeted: boolean,
  plugin: string,
): Finding[] {
  const { declaration } = skill;
  if (declaration === undefined) return [];
  const { frontmatter } = skill.file;
  /** The key's value node, following an alias, so that its spelling can be read. */
  const valueNode = (key: string): unknown => {
    if (frontmatter === undefined) return undefined;
    const node: unknown = frontmatter.get(key, true);
    return isAlias(node) ? node.resolve(frontmatter) : node;
  };
  const restrictingLabel = HOST_LABELS[AUTHORED_RESTRICTIONS_HOST];
  const onRestrictingHost =
    audienceHost.kind === 'grid' && audienceHost.id === AUTHORED_RESTRICTIONS_HOST;
  const label = audienceHost.kind === 'grid' ? HOST_LABELS[audienceHost.id] : audienceHost.label;

  const findings: Finding[] = [];
  for (const { key, value, restrictsTo } of AUTHORED_RESTRICTIONS) {
    if (readClaudeCodeBoolean(valueNode(key)) !== value || declaration.audience === restrictsTo) {
      continue;
    }
    const stated = `${key}: ${String(value)}`;
    if (onRestrictingHost && declaration.audience !== 'both') {
      findings.push({
        severity: 'soft',
        code: 'skill-audience-conflict',
        plugin,
        message: `skill "${skill.name}" on ${label}: ${stated} restricts the skill to the ${restrictsTo}, but its declared audience is ${declaration.audience}; neither the user nor the agent can then invoke it there`,
        hint: `remove ${stated}, or change audience to match it`,
      });
    } else if (
      audienceHost.kind !== 'grid' &&
      restrictingHostTargeted &&
      declaration.audience === 'both'
    ) {
      findings.push({
        severity: 'soft',
        code: 'skill-audience-conflict',
        plugin,
        message: `skill "${skill.name}" on ${label}: ${stated} restricts the skill to the ${restrictsTo} on ${restrictingLabel}, but not on ${label}, where it is emitted for both the user and the agent`,
        hint: `replace ${stated} with audience: ${restrictsTo} to restrict the skill on every host that can`,
      });
    }
  }
  return findings;
}

/** The changes that carry a skill emitted in place: the source keys removed, when it states any. */
function emitInPlace(skill: SourceSkill): HostFileChange[] {
  return statesSourceKey(skill)
    ? [{ kind: 'write', path: `${skill.dir}/SKILL.md`, content: renderHostSkillFile(skill) }]
    : [];
}

/** What a declaration that cannot be used says about the skill, in a diagnostic. */
const UNUSABLE_DECLARATION = 'its audience declaration cannot be used as written';

/**
 * What a host the unified model does not cover yet gets for one skill. Nothing on such a host can
 * enforce an audience, so a skill restricted to the user or to the agent, or whose declaration
 * cannot be used, is left out of its output with a warning (spec section 3: a restriction is never
 * silently dropped). A skill for both is emitted with the source keys removed. Those hosts report
 * no outcomes until they are re-expressed against the model (spec section 4.2).
 */
function projectOntoUncoveredHost(
  skill: SourceSkill,
  label: string,
  plugin: string,
): { readonly changes: HostFileChange[]; readonly findings: Finding[] } {
  const { declaration } = skill;
  if (declaration?.audience === 'both') return { changes: emitInPlace(skill), findings: [] };
  return {
    changes: [{ kind: 'remove', path: skill.dir }],
    findings: [
      {
        severity: 'soft',
        code: 'skill-audience-omitted',
        plugin,
        message:
          declaration === undefined
            ? `skill "${skill.name}" on ${label}: left out, because ${UNUSABLE_DECLARATION}, so the audience it intends is unknown`
            : `skill "${skill.name}" on ${label}: left out, because it is declared for the ${declaration.audience} only and ${label} has no way to enforce that`,
        hint: `confirm the plugin still works on ${label} without this skill`,
      },
    ],
  };
}

/**
 * The one exception to {@link projectOntoUncoveredHost}: a host that installs skills from the
 * plugin's authored source (Vercel Skills) would still find a skill the build leaves out, so
 * omission is impossible there. The skill is kept, with the source keys removed from the build's
 * own output, and a restriction it declares, or one that cannot be read, is reported as one that
 * cannot be honoured on that host.
 */
function projectOntoSourceInstalledHost(
  skill: SourceSkill,
  label: string,
  gap: string,
  plugin: string,
): { readonly changes: HostFileChange[]; readonly findings: Finding[] } {
  const changes = emitInPlace(skill);
  const { declaration } = skill;
  if (declaration?.audience === 'both') return { changes, findings: [] };
  return {
    changes,
    findings: [
      {
        severity: 'soft',
        code: 'skill-audience-unenforced',
        plugin,
        message:
          declaration === undefined
            ? `skill "${skill.name}" on ${label}: ${UNUSABLE_DECLARATION}, so whatever audience it intends cannot be honoured there. ${gap} The skill is available to both the user and the agent there.`
            : `skill "${skill.name}" on ${label}: it is declared for the ${declaration.audience} only, and that restriction cannot be honoured there. ${gap} The skill is available to both the user and the agent there.`,
        hint: `confirm the skill may be invoked by both the user and the agent on ${label}, or stop targeting ${label} with this plugin`,
      },
    ],
  };
}

/**
 * Projects every skill's audience onto one host.
 *
 * `skillsEntries` names everything directly under the plugin's `skills/` directory, whether or not
 * it is a readable skill, so that a renamed skill is never moved onto something that is already
 * there.
 *
 * For a host the unified model does not cover yet, no outcome is reported: a restricted skill, or one
 * whose declaration cannot be used, is left out with a `soft` finding, and every other skill only
 * loses the source keys. On a host that installs from the authored source, the restricted skill is
 * kept instead, with a `soft` finding that its restriction cannot be honoured there.
 *
 * For a host the grid describes, the result holds one outcome per skill with a usable declaration.
 * A skill whose declaration cannot be used is left out of the host's output without an outcome: its
 * intended audience is unknown, and emitting it could widen that audience. The reader of the
 * declaration reports why.
 *
 * A `hard` finding means the build fails for this host (spec section 5.1); the skill it concerns
 * is then reported as left out.
 *
 * `restrictingHostTargeted` says whether Claude Code is among the plugin's targets, which decides
 * whether a hand-written Claude Code key is worth a warning on another host; see
 * {@link authoredRestrictionFindings}.
 *
 * Changes are ordered so that they can be applied one after another: removals, then moves (a
 * directory is moved away before another is moved onto its path), then writes.
 */
export function projectAudienceForHost(
  grid: Grid,
  audienceHost: AudienceHost,
  skills: readonly SourceSkill[],
  skillsEntries: readonly string[],
  plugin: string,
  restrictingHostTargeted: boolean,
): HostAudienceResult {
  const conflicts = skills.flatMap((skill) =>
    authoredRestrictionFindings(skill, audienceHost, restrictingHostTargeted, plugin),
  );
  if (audienceHost.kind !== 'grid') {
    const projected = skills.map((skill) =>
      audienceHost.kind === 'uncovered'
        ? projectOntoUncoveredHost(skill, audienceHost.label, plugin)
        : projectOntoSourceInstalledHost(skill, audienceHost.label, audienceHost.gap, plugin),
    );
    const changes = projected.flatMap((item) => item.changes);
    return {
      // Removals first, as on every host, so the list can be applied one change at a time.
      changes: [
        ...changes.filter((change) => change.kind === 'remove'),
        ...changes.filter((change) => change.kind !== 'remove'),
      ],
      outcomes: [],
      findings: [...projected.flatMap((item) => item.findings), ...conflicts],
      leftOut: changes.flatMap((change) => (change.kind === 'remove' ? [change.path] : [])),
    };
  }

  const host = audienceHost.id;
  const label = HOST_LABELS[host];
  const makeFinding = (
    severity: Finding['severity'],
    code: Finding['code'],
    skill: SourceSkill,
    message: string,
    hint: string,
  ): Finding => ({
    severity,
    code,
    plugin,
    message: `skill "${skill.name}" on ${label}: ${message}`,
    hint,
  });
  const outcomeBase = (skill: SourceSkill) => ({
    feature: SKILL_AUDIENCE_FEATURE,
    subject: skill.name,
    host,
  });
  const leftOut = (skill: SourceSkill, finding: Finding): FeatureOutcome => ({
    ...outcomeBase(skill),
    implementation: 'unavailable',
    fidelity: ['omitted'],
    findings: [finding],
  });

  const plans = skills.map((skill): SkillPlan => {
    const { declaration } = skill;
    if (declaration === undefined) {
      return { skill, emitted: false, outputName: skill.name, prefixed: false };
    }
    const decision = decideAudience(grid, host, declaration);
    const phrase = AUDIENCE_PHRASES[AUDIENCE_FEATURES[declaration.audience]];

    const refutedFindings =
      decision.kind !== 'native' && decision.refuted !== undefined
        ? [
            makeFinding(
              'soft',
              'native-form-refuted',
              skill,
              `${label}'s own form for ${phrase} (grid statement ${gridStatement(declaration)}) is not used by default, because the capability grid records a failed evaluation of it: ${decision.refuted.evaluations.map(describeEvaluation).join('; ')}. The form not used: ${decision.refuted.mechanism}`,
              REFUTED_HINTS[decision.kind](label),
            ),
          ]
        : [];

    if (decision.kind === 'conditional-read') {
      // The spec calls for the projection here; leaving the skill out or widening it instead would
      // silently depart from it, so the build fails for this host until the projection is built.
      const finding = makeFinding(
        'hard',
        'projection-not-implemented',
        skill,
        `the capability grid enables the conditional-read projection for ${phrase} on ${label}, so the skill must be reached through it there, but this package cannot build that projection yet. ${decision.mechanism}`,
        `stop targeting ${label} with this plugin until the conditional-read projection is supported, or remove the skill's agent-only restriction`,
      );
      return {
        skill,
        emitted: false,
        outputName: skill.name,
        prefixed: false,
        outcome: { ...leftOut(skill, finding), findings: [...refutedFindings, finding] },
      };
    }

    if (decision.kind === 'omit') {
      const finding = makeFinding(
        'soft',
        'skill-audience-omitted',
        skill,
        refutedFindings.length > 0
          ? `left out, because ${label}'s own form for ${phrase} failed an evaluation and is not used by default`
          : `left out, because ${label} cannot enforce ${phrase}. ${decision.mechanism}`,
        declaration.audience === 'agent'
          ? `confirm the plugin still works on ${label} without this skill, or set audience-fallback: widen to keep it there under the "${AGENT_ONLY_PREFIX}" prefix`
          : `confirm the plugin still works on ${label} without this skill`,
      );
      return {
        skill,
        emitted: false,
        outputName: skill.name,
        prefixed: false,
        outcome: { ...leftOut(skill, finding), findings: [...refutedFindings, finding] },
      };
    }

    const failures = skill.leftOutFindings ?? [];
    const [firstFailure] = failures;
    if (firstFailure !== undefined) {
      return {
        skill,
        emitted: false,
        outputName: skill.name,
        prefixed: false,
        outcome: { ...leftOut(skill, firstFailure), findings: [...refutedFindings, ...failures] },
      };
    }

    if (decision.kind === 'prefix') {
      const outputName = `${AGENT_ONLY_PREFIX}${skill.name}`;
      const finding = makeFinding(
        'soft',
        'skill-audience-widened',
        skill,
        decision.refuted === undefined
          ? `emitted as "${outputName}". The prefix signals that the skill is meant for the agent, but users can still invoke it there. ${decision.mechanism}`
          : `emitted as "${outputName}", because ${label}'s own form for ${phrase} failed an evaluation and is not used by default. The prefix signals that the skill is meant for the agent, but users can still invoke it there.`,
        `remove audience-fallback: widen to leave the skill out of ${label} instead`,
      );
      return {
        skill,
        emitted: true,
        outputName,
        prefixed: true,
        outcome: {
          ...outcomeBase(skill),
          ...PREFIX_FALLBACK_REPORT,
          findings: [...refutedFindings, finding],
        },
      };
    }

    const plan: SkillPlan = {
      skill,
      emitted: true,
      outputName: skill.name,
      prefixed: false,
      ...(decision.control?.kind === 'frontmatter'
        ? { frontmatterKey: { key: decision.control.key, value: decision.control.value } }
        : {}),
      outcome: {
        ...outcomeBase(skill),
        implementation: 'native',
        fidelity: decision.fidelity,
        findings:
          decision.fidelity.length === 0
            ? []
            : [
                makeFinding(
                  'soft',
                  'skill-audience-reduced',
                  skill,
                  `${phrase} is honoured only in part (${decision.fidelity.join(', ')}). ${decision.mechanism}`,
                  `check whether the plugin relies on the restriction on ${label}`,
                ),
              ],
      },
    };

    if (decision.control?.kind === 'codex-policy-file') {
      const source = skill.codexPolicyFile;
      const policy =
        source.kind === 'unusable'
          ? { problem: source.problem }
          : codexPolicyFileContent(source.kind === 'file' ? source.content : undefined);
      if ('problem' in policy) {
        plan.emitted = false;
        plan.outcome = leftOut(
          skill,
          makeFinding(
            'hard',
            // Content the host's format rejects, as opposed to a file that cannot be used at all.
            source.kind === 'unusable' ? 'source-unreadable' : 'schema-invalid',
            skill,
            `${skill.dir}/${CODEX_POLICY_FILE} ${policy.problem}, so implicit invocation cannot be turned off in it`,
            `fix ${skill.dir}/${CODEX_POLICY_FILE}, or remove it to have one generated`,
          ),
        );
      } else if (policy.content !== undefined) {
        plan.policyFileContent = policy.content;
      }
    }
    return plan;
  });

  checkPrefixedNames(plans, skillsEntries, label, (skill, message, hint) =>
    leftOut(skill, makeFinding('hard', 'skill-audience-prefix-invalid', skill, message, hint)),
  );

  const outcomes = plans.flatMap((plan) => (plan.outcome === undefined ? [] : [plan.outcome]));
  return {
    changes: orderedChanges(plans),
    outcomes,
    findings: [...outcomes.flatMap((outcome) => outcome.findings), ...conflicts],
    leftOut: plans.filter((plan) => !plan.emitted).map((plan) => plan.skill.dir),
  };
}

/**
 * Applies the build failures of the prefix fallback (spec section 5.1). A prefixed name must:
 *
 * - still be a valid skill name;
 * - fit in 64 characters;
 * - not be the name of another skill in the same host's output;
 * - not be the name of anything that stays under `skills/` on that host, since the skill's
 *   directory takes the prefixed name too. Names are compared as a case-insensitive file system
 *   compares them, so that the rename can be applied on any of them. An entry stays unless it is a skill this host leaves
 *   out or itself moves under the prefix; a directory without a readable skill, a file and a skill
 *   emitted in place all stay;
 * - not be one of a set of renames that land on each other's directories in a cycle, which no
 *   order of moves can apply.
 *
 * A skill that fails is taken out of the output and reported as left out, with a `hard` finding for
 * each rule it breaks.
 */
function checkPrefixedNames(
  plans: SkillPlan[],
  skillsEntries: readonly string[],
  label: string,
  failure: (skill: SourceSkill, message: string, hint: string) => FeatureOutcome,
): void {
  const emitted = plans.filter((plan) => plan.emitted);
  const prefixed = emitted.filter((plan) => plan.prefixed);
  const failures = new Map<SkillPlan, FeatureOutcome[]>();
  const fail = (plan: SkillPlan, message: string, hint: string): void => {
    failures.set(plan, [...(failures.get(plan) ?? []), failure(plan.skill, message, hint)]);
  };
  const leaveOutHint = `remove audience-fallback: widen to leave it out of ${label} instead`;
  const renameHint = `rename one of the two, or ${leaveOutHint}`;

  const planByDirName = new Map(plans.map((plan) => [baseName(plan.skill.dir), plan]));
  /** An entry under `skills/` that this host removes or moves away before anything lands there. */
  const vacated = (entry: string): boolean => {
    const owner = planByDirName.get(entry);
    return owner !== undefined && (!owner.emitted || owner.prefixed);
  };

  for (const plan of prefixed) {
    const { outputName } = plan;
    const ownDirName = baseName(plan.skill.dir);
    if (!SKILL_NAME_RE.test(outputName)) {
      fail(
        plan,
        `the prefixed name "${outputName}" is not a valid skill name: names use lowercase letters, digits and single hyphens`,
        `rename the skill, or ${leaveOutHint}`,
      );
    }
    if (outputName.length > MAX_SKILL_NAME_LENGTH) {
      fail(
        plan,
        `the prefixed name "${outputName}" is ${String(outputName.length)} characters long, over the ${String(MAX_SKILL_NAME_LENGTH)}-character limit for a skill name`,
        `shorten the skill's name to ${String(MAX_SKILL_NAME_LENGTH - AGENT_ONLY_PREFIX.length)} characters or fewer, or ${leaveOutHint}`,
      );
    }
    for (const other of emitted) {
      if (other !== plan && other.outputName === outputName) {
        fail(
          plan,
          `the prefixed name "${outputName}" conflicts with skill "${other.skill.name}" (${other.skill.dir}), which has that name on ${label}`,
          renameHint,
        );
      }
    }
    if (ownDirName !== outputName && samePath(ownDirName, outputName)) {
      fail(
        plan,
        `the prefixed name "${outputName}" differs from the skill's directory "${ownDirName}" only in letter case or Unicode form, so the directory cannot be renamed to it on every file system`,
        `rename the directory to "${outputName}", or ${leaveOutHint}`,
      );
    }
    for (const entry of skillsEntries) {
      if (entry === ownDirName || !samePath(entry, outputName) || vacated(entry)) continue;
      const occupant = planByDirName.get(entry);
      // A skill emitted in place under that very name is already reported above.
      if (occupant?.outputName === outputName) continue;
      fail(
        plan,
        occupant === undefined
          ? `the prefixed name "${outputName}" conflicts with skills/${entry}, which is already in the plugin`
          : `the prefixed name "${outputName}" conflicts with skill "${occupant.skill.name}" (${occupant.skill.dir}), whose directory has that name on ${label}`,
        renameHint,
      );
    }
  }

  // Renames that pass every rule above may still chain: one skill's new directory is another's
  // old one. Peel off renames whose target path is free; whatever is left forms a cycle.
  // A skill whose directory already has the prefixed name stays where it is.
  let pending = prefixed.filter(
    (plan) => !failures.has(plan) && baseName(plan.skill.dir) !== plan.outputName,
  );
  for (;;) {
    const blockedPaths = new Set(pending.map((plan) => foldPath(baseName(plan.skill.dir))));
    const free = pending.filter((plan) => !blockedPaths.has(foldPath(plan.outputName)));
    if (free.length === 0) break;
    pending = pending.filter((plan) => !free.includes(plan));
  }
  for (const plan of pending) {
    const occupant = pending.find((other) => samePath(baseName(other.skill.dir), plan.outputName));
    fail(
      plan,
      `the prefixed name "${plan.outputName}" conflicts with skill "${occupant?.skill.name ?? plan.outputName}" (${occupant?.skill.dir ?? `skills/${plan.outputName}`}), and the two renames cannot both be applied`,
      renameHint,
    );
  }

  for (const [plan, outcomes] of failures) {
    const first = outcomes[0];
    if (first === undefined) continue;
    plan.emitted = false;
    plan.outcome = { ...first, findings: outcomes.flatMap((outcome) => outcome.findings) };
  }
}

/**
 * The changes that carry every planned skill into a host's output, in an order that can be applied
 * one change at a time: removals first, so that a left-out skill's path is free; then moves, each
 * directory moved away before another is moved onto its path; then writes, at the paths the moves
 * produced. Each file is written at most once, with everything every transform changed in it.
 */
function orderedChanges(plans: readonly SkillPlan[]): HostFileChange[] {
  const removes: HostFileChange[] = [];
  const writes: HostFileChange[] = [];
  let pendingMoves: { readonly from: string; readonly to: string }[] = [];

  for (const plan of plans) {
    const { skill } = plan;
    if (!plan.emitted) {
      removes.push({ kind: 'remove', path: skill.dir });
      continue;
    }
    let dir = skill.dir;
    if (plan.prefixed && baseName(skill.dir) !== plan.outputName) {
      dir = `${parentDir(skill.dir)}${plan.outputName}`;
      pendingMoves.push({ from: skill.dir, to: dir });
    }
    const content = renderHostSkillFile(skill, {
      ...(plan.prefixed ? { name: plan.outputName } : {}),
      ...(plan.frontmatterKey !== undefined ? { key: plan.frontmatterKey } : {}),
    });
    if (
      plan.prefixed ||
      plan.frontmatterKey !== undefined ||
      statesSourceKey(skill) ||
      skill.fileEdited === true
    ) {
      writes.push({ kind: 'write', path: `${dir}/SKILL.md`, content });
    }
    // One write holds every edit to the policy file: the audience's own is computed from the text
    // an earlier transform left, and that text is written as it stands when the audience adds
    // nothing to it.
    const policyFile = skill.codexPolicyFile;
    const policyFileContent =
      plan.policyFileContent ??
      (policyFile.kind === 'file' && policyFile.edited === true ? policyFile.content : undefined);
    if (policyFileContent !== undefined) {
      writes.push({
        kind: 'write',
        path: `${dir}/${CODEX_POLICY_FILE}`,
        content: policyFileContent,
      });
    }
  }

  const moves: HostFileChange[] = [];
  while (pendingMoves.length > 0) {
    const sources = new Set(pendingMoves.map((move) => foldPath(move.from)));
    // The name checks leave no cycle, so some move always has a free destination.
    const ready = pendingMoves.filter((move) => !sources.has(foldPath(move.to)));
    if (ready.length === 0) {
      throw new Error('skill renames form a cycle that the name checks should have rejected');
    }
    moves.push(...ready.map((move) => ({ kind: 'move' as const, ...move })));
    pendingMoves = pendingMoves.filter((move) => !ready.includes(move));
  }

  return [...removes, ...moves, ...writes];
}
