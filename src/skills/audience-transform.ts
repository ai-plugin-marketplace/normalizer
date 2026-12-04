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
 * runs first: the draft this transform receives may already carry its edits, and the files written
 * for it hold both. A hand-written key that disagrees with the declaration is reported.
 *
 * The transform edits one skill's per-host draft at a time and records what it decided there: the
 * skill's status, its name in the host's output, its audience control and its outcome. Checking the
 * prefixed names against each other, and rendering the drafts into file changes, happen once per
 * host after every skill has been projected. Reading the plugin from disk belongs to the caller.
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

import { isAlias, isScalar } from 'yaml';

import { skillSupport } from '../capability-grid/lookup.js';
import type { SkillFeature } from '../capability-grid/lookup.js';
import type { EvaluationEvidence, Grid, HostId } from '../capability-grid/schema.js';
import type { Finding } from '../findings.js';
import type { FeatureOutcome } from '../outcome-report.js';
import type { FidelityOutcome } from '../outcome.js';
import type { SkillAudienceDeclaration, SkillAudienceFallback } from './audience.js';
import { readClaudeCodeBoolean } from './claude-code-boolean.js';
import {
  CODEX_POLICY_FILE,
  codexPolicyFileContent,
  currentPolicyFileText,
} from './codex-policy-file.js';
import { EMITTED_SKILL_SCOPE, HOST_LABELS, statesSourceKey, withoutSourceKeys } from './model.js';
import type { AudienceHost, HostSkillDraft, ProjectionContext, SourceSkill } from './model.js';
import { AGENT_ONLY_PREFIX, prefixedNameFailures } from './skill-renames.js';

/** The feature identifier under which audience outcomes are reported. */
const SKILL_AUDIENCE_FEATURE = 'skills.audience';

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
/**
 * Whether {@link authoredRestrictionFindings} can report anything about a skill with this
 * declaration on this host, and so whether it reads the skill's frontmatter as it stands there.
 */
export function readsAuthoredRestrictions(
  audienceHost: AudienceHost,
  declaration: SkillAudienceDeclaration | undefined,
  restrictingHostTargeted: boolean,
): boolean {
  if (declaration === undefined) return false;
  return audienceHost.kind === 'grid'
    ? audienceHost.id === AUTHORED_RESTRICTIONS_HOST && declaration.audience !== 'both'
    : restrictingHostTargeted && declaration.audience === 'both';
}

function authoredRestrictionFindings(
  draft: HostSkillDraft,
  audienceHost: AudienceHost,
  restrictingHostTargeted: boolean,
  plugin: string,
): Finding[] {
  const { source: skill } = draft;
  const { declaration } = skill;
  if (
    declaration === undefined ||
    !readsAuthoredRestrictions(audienceHost, declaration, restrictingHostTargeted)
  ) {
    return [];
  }
  // The keys as they stand for the host: an earlier transform may have changed what one resolves to.
  const frontmatter = draft.frontmatter ?? skill.file.frontmatter;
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

/**
 * Writes the host's `SKILL.md` frontmatter for an emitted skill: the frontmatter as it stands for
 * the host, without the source keys, with the given name and native control set. Nothing is
 * written when the file would be as authored: no earlier edit, no source key, no name or control.
 * Without a name, and without a control the frontmatter does not already state, the frontmatter is
 * the one the reader or the frontmatter transform already wrote as text while checking it, and that
 * text is kept for rendering.
 */
function writeHostFrontmatter(
  draft: HostSkillDraft,
  edits: { readonly name?: string; readonly key?: { key: string; value: boolean } } = {},
): void {
  const base = draft.frontmatter ?? draft.source.file.frontmatter;
  if (base === undefined) return;
  if (
    draft.frontmatter === undefined &&
    !statesSourceKey(draft.source) &&
    edits.name === undefined &&
    edits.key === undefined
  ) {
    return;
  }
  const writtenText =
    draft.frontmatter === undefined ? draft.source.hostFrontmatterText : draft.frontmatterText;
  const copy = withoutSourceKeys(base);
  // Setting a key that holds a scalar keeps that node and assigns its value in place, so a control
  // the frontmatter already states with that value leaves the document as it was.
  const keyStated =
    edits.key === undefined || statesValue(copy.get(edits.key.key, true), edits.key.value);
  if (edits.name !== undefined) copy.set('name', edits.name);
  if (edits.key !== undefined) copy.set(edits.key.key, edits.key.value);
  draft.frontmatter = copy;
  draft.frontmatterText = edits.name === undefined && keyStated ? writtenText : undefined;
}

/** Whether a frontmatter value node is a scalar that holds exactly `value`. */
function statesValue(node: unknown, value: boolean): boolean {
  return isScalar(node) && node.value === value;
}

/**
 * Leaves the skill out of the host for a reason of this transform's own, with the outcome that
 * says why, if any. A skill that is not part of the host's output has no frontmatter there to
 * report on, so whatever the frontmatter transform reported about its keys is dropped.
 */
function leaveOut(draft: HostSkillDraft, outcome: FeatureOutcome | undefined): void {
  const findings = outcome?.findings ?? [];
  draft.status = { leftOut: findings };
  draft.audience.outcome = outcome;
  draft.audience.findings = findings;
  draft.keys = { outcomes: [], findings: [], unrecordedKeys: [] };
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
function projectOntoUncoveredHost(draft: HostSkillDraft, label: string, plugin: string): void {
  const { source } = draft;
  const { declaration } = source;
  if (declaration?.audience === 'both') {
    writeHostFrontmatter(draft);
    return;
  }
  draft.status = { leftOut: [] };
  draft.audience.findings = [
    {
      severity: 'soft',
      code: 'skill-audience-omitted',
      plugin,
      message:
        declaration === undefined
          ? `skill "${source.name}" on ${label}: left out, because ${UNUSABLE_DECLARATION}, so the audience it intends is unknown`
          : `skill "${source.name}" on ${label}: left out, because it is declared for the ${declaration.audience} only and ${label} has no way to enforce that`,
      hint: `confirm the plugin still works on ${label} without this skill`,
    },
  ];
}

/**
 * The one exception to {@link projectOntoUncoveredHost}: a host that installs skills from the
 * plugin's authored source (Vercel Skills) would still find a skill the build leaves out, so
 * omission is impossible there. The skill is kept, with the source keys removed from the build's
 * own output, and a restriction it declares, or one that cannot be read, is reported as one that
 * cannot be honoured on that host.
 */
function projectOntoSourceInstalledHost(
  draft: HostSkillDraft,
  label: string,
  gap: string,
  plugin: string,
): void {
  const { source } = draft;
  writeHostFrontmatter(draft);
  const { declaration } = source;
  if (declaration?.audience === 'both') return;
  draft.audience.findings = [
    {
      severity: 'soft',
      code: 'skill-audience-unenforced',
      plugin,
      message:
        declaration === undefined
          ? `skill "${source.name}" on ${label}: ${UNUSABLE_DECLARATION}, so whatever audience it intends cannot be honoured there. ${gap} The skill is available to both the user and the agent there.`
          : `skill "${source.name}" on ${label}: it is declared for the ${declaration.audience} only, and that restriction cannot be honoured there. ${gap} The skill is available to both the user and the agent there.`,
      hint: `confirm the skill may be invoked by both the user and the agent on ${label}, or stop targeting ${label} with this plugin`,
    },
  ];
}

/** A finding about one skill on a grid host. */
function skillFinding(
  plugin: string,
  host: HostId,
  severity: Finding['severity'],
  code: Finding['code'],
  skill: SourceSkill,
  message: string,
  hint: string,
): Finding {
  return {
    severity,
    code,
    plugin,
    message: `skill "${skill.name}" on ${HOST_LABELS[host]}: ${message}`,
    hint,
  };
}

/** The audience outcome of a skill left out of a grid host, with the finding that says why. */
function leftOutOutcome(host: HostId, skill: SourceSkill, finding: Finding): FeatureOutcome {
  return {
    feature: SKILL_AUDIENCE_FEATURE,
    subject: skill.name,
    host,
    implementation: 'unavailable',
    fidelity: ['omitted'],
    findings: [finding],
  };
}

/**
 * Projects one skill's audience onto one host, editing its draft.
 *
 * For a host the unified model does not cover yet, no outcome is reported: a restricted skill, or one
 * whose declaration cannot be used, is left out with a `soft` finding, and every other skill only
 * loses the source keys. On a host that installs from the authored source, the restricted skill is
 * kept instead, with a `soft` finding that its restriction cannot be honoured there.
 *
 * For a host the grid describes, a skill with a usable declaration gets one outcome. A skill whose
 * declaration cannot be used is left out of the host's output without an outcome: its intended
 * audience is unknown, and emitting it could widen that audience. The reader of the declaration
 * reports why. A skill the frontmatter transform left out is reported as left out with its
 * findings, unless the audience leaves it out of the host anyway.
 *
 * A `hard` finding means the build fails for this host (spec section 5.1); the skill it concerns
 * is then reported as left out.
 *
 * Every host also gets the hand-written invocation keys that disagree with the declaration; see
 * {@link authoredRestrictionFindings}.
 *
 * A prefixed name is not checked here; {@link applyPrefixedNameChecks} checks every skill's at once.
 */
export function projectAudience(draft: HostSkillDraft, context: ProjectionContext): void {
  const { source: skill } = draft;
  const { host: audienceHost, plugin, grid } = context;
  draft.audience.conflicts = authoredRestrictionFindings(
    draft,
    audienceHost,
    context.restrictingHostTargeted,
    plugin,
  );
  if (audienceHost.kind === 'uncovered') {
    projectOntoUncoveredHost(draft, audienceHost.label, plugin);
    return;
  }
  if (audienceHost.kind === 'source-installed') {
    projectOntoSourceInstalledHost(draft, audienceHost.label, audienceHost.gap, plugin);
    return;
  }

  const host = audienceHost.id;
  const label = HOST_LABELS[host];
  const makeFinding = (
    severity: Finding['severity'],
    code: Finding['code'],
    message: string,
    hint: string,
  ): Finding => skillFinding(plugin, host, severity, code, skill, message, hint);
  const outcomeBase = { feature: SKILL_AUDIENCE_FEATURE, subject: skill.name, host };
  const report = (outcome: FeatureOutcome): void => {
    draft.audience.outcome = outcome;
    draft.audience.findings = outcome.findings;
  };

  const { declaration } = skill;
  if (declaration === undefined) {
    leaveOut(draft, undefined);
    return;
  }
  const decision = decideAudience(grid, host, declaration);
  const phrase = AUDIENCE_PHRASES[AUDIENCE_FEATURES[declaration.audience]];

  const refutedFindings =
    decision.kind !== 'native' && decision.refuted !== undefined
      ? [
          makeFinding(
            'soft',
            'native-form-refuted',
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
      `the capability grid enables the conditional-read projection for ${phrase} on ${label}, so the skill must be reached through it there, but this package cannot build that projection yet. ${decision.mechanism}`,
      `stop targeting ${label} with this plugin until the conditional-read projection is supported, or remove the skill's agent-only restriction`,
    );
    leaveOut(draft, {
      ...leftOutOutcome(host, skill, finding),
      findings: [...refutedFindings, finding],
    });
    return;
  }

  if (decision.kind === 'omit') {
    const finding = makeFinding(
      'soft',
      'skill-audience-omitted',
      refutedFindings.length > 0
        ? `left out, because ${label}'s own form for ${phrase} failed an evaluation and is not used by default`
        : `left out, because ${label} cannot enforce ${phrase}. ${decision.mechanism}`,
      declaration.audience === 'agent'
        ? `confirm the plugin still works on ${label} without this skill, or set audience-fallback: widen to keep it there under the "${AGENT_ONLY_PREFIX}" prefix`
        : `confirm the plugin still works on ${label} without this skill`,
    );
    leaveOut(draft, {
      ...leftOutOutcome(host, skill, finding),
      findings: [...refutedFindings, finding],
    });
    return;
  }

  // Left out by the frontmatter transform: reported here, with that transform's findings.
  if (draft.status !== 'emitted') {
    const failures = draft.status.leftOut;
    const [firstFailure] = failures;
    if (firstFailure !== undefined) {
      report({
        ...leftOutOutcome(host, skill, firstFailure),
        findings: [...refutedFindings, ...failures],
      });
    }
    return;
  }

  if (decision.kind === 'prefix') {
    const outputName = `${AGENT_ONLY_PREFIX}${skill.name}`;
    const finding = makeFinding(
      'soft',
      'skill-audience-widened',
      decision.refuted === undefined
        ? `emitted as "${outputName}". The prefix signals that the skill is meant for the agent, but users can still invoke it there. ${decision.mechanism}`
        : `emitted as "${outputName}", because ${label}'s own form for ${phrase} failed an evaluation and is not used by default. The prefix signals that the skill is meant for the agent, but users can still invoke it there.`,
      `remove audience-fallback: widen to leave the skill out of ${label} instead`,
    );
    draft.outputName = outputName;
    writeHostFrontmatter(draft, { name: outputName });
    report({ ...outcomeBase, ...PREFIX_FALLBACK_REPORT, findings: [...refutedFindings, finding] });
    return;
  }

  if (decision.control?.kind === 'codex-policy-file') {
    const source = skill.codexPolicyFile;
    const policy =
      source.kind === 'unusable'
        ? { problem: source.problem }
        : codexPolicyFileContent(currentPolicyFileText(draft));
    if ('problem' in policy) {
      leaveOut(
        draft,
        leftOutOutcome(
          host,
          skill,
          makeFinding(
            'hard',
            // Content the host's format rejects, as opposed to a file that cannot be used at all.
            source.kind === 'unusable' ? 'source-unreadable' : 'schema-invalid',
            `${skill.dir}/${CODEX_POLICY_FILE} ${policy.problem}, so implicit invocation cannot be turned off in it`,
            `fix ${skill.dir}/${CODEX_POLICY_FILE}, or remove it to have one generated`,
          ),
        ),
      );
      return;
    }
    if (policy.content !== undefined) draft.policyFileContent = policy.content;
  }

  writeHostFrontmatter(
    draft,
    decision.control?.kind === 'frontmatter'
      ? { key: { key: decision.control.key, value: decision.control.value } }
      : {},
  );
  report({
    ...outcomeBase,
    implementation: 'native',
    fidelity: decision.fidelity,
    findings:
      decision.fidelity.length === 0
        ? []
        : [
            makeFinding(
              'soft',
              'skill-audience-reduced',
              `${phrase} is honoured only in part (${decision.fidelity.join(', ')}). ${decision.mechanism}`,
              `check whether the plugin relies on the restriction on ${label}`,
            ),
          ],
  });
}

/**
 * Applies the build failures of the prefix fallback (spec section 5.1) across every skill of one
 * host, once each skill's audience is projected: a skill whose prefixed name breaks a rule (see
 * {@link prefixedNameFailures}) is taken out of the output and reported as left out, with a `hard`
 * finding for each rule it breaks. Only a grid host prefixes a skill.
 */
export function applyPrefixedNameChecks(
  drafts: readonly HostSkillDraft[],
  context: ProjectionContext,
): void {
  if (context.host.kind !== 'grid') return;
  const host = context.host.id;
  for (const [draft, failures] of prefixedNameFailures(
    drafts,
    context.skillsEntries,
    HOST_LABELS[host],
  )) {
    const findings = failures.map(({ message, hint }) =>
      skillFinding(
        context.plugin,
        host,
        'hard',
        'skill-audience-prefix-invalid',
        draft.source,
        message,
        hint,
      ),
    );
    const [first] = findings;
    if (first === undefined) continue;
    leaveOut(draft, { ...leftOutOutcome(host, draft.source, first), findings });
  }
}
