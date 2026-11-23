/**
 * The audience transform: carries each skill's declared audience to one host.
 *
 * For a host the capability grid describes, the transform asks the grid how that host supports the
 * declared audience for a skill installed with a plugin, and builds what the answer calls for:
 *
 * - a `native` answer: the host's own control (a frontmatter key, or a policy file beside the
 *   skill);
 * - an `unavailable` answer: the skill is left out of that host with a warning, or, for an
 *   agent-only skill whose author chose `audience-fallback: widen`, kept under the `agent-only-`
 *   prefix.
 *
 * Whether a host supports an audience is never decided here: it is read from the grid. What this
 * module does own is how each native control is written, since the grid describes a control in
 * prose only, and the rules of the prefix fallback.
 *
 * For a host the grid does not describe, the transform only removes the two source keys; those
 * hosts are re-expressed against the model later, and nothing is reported for them.
 *
 * The transform is pure: it takes parsed skills and returns the changes, outcomes and findings for
 * one host. Reading the plugin from disk belongs to the caller.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 4, 4.2, 4.3, 5.1, 5.3, 7 and 9
 * @see ../../docs/capability-grid.md
 * @see https://code.claude.com/docs/en/skills.md#control-who-invokes-a-skill
 * @see https://learn.chatgpt.com/docs/build-skills.md#optional-metadata
 */

import { parseDocument } from 'yaml';

import { skillSupport } from '../capability-grid/lookup.js';
import type { SkillFeature } from '../capability-grid/lookup.js';
import type { Grid, HostId, SkillScope } from '../capability-grid/schema.js';
import type { Finding } from '../findings.js';
import type { HostFileChange } from '../host-file-change.js';
import type { FeatureOutcome } from '../outcome-report.js';
import type { FidelityOutcome } from '../outcome.js';
import type { SkillAudienceDeclaration, SkillAudienceFallback } from './audience.js';
import { renderSkillFile } from './skill-file.js';
import type { SkillFile } from './skill-file.js';

/** The feature identifier under which audience outcomes are reported. */
const SKILL_AUDIENCE_FEATURE = 'skills.audience';

/** The source-only frontmatter keys, removed from every host's output (spec section 5.3). */
const SOURCE_KEYS = ['audience', 'audience-fallback'] as const;

/**
 * The scope every lookup uses. This package emits plugins, so a skill it emits is always one
 * installed with a plugin; some host facts differ for a skill that lives in a project.
 */
const EMITTED_SKILL_SCOPE: SkillScope = 'plugin';

/** The prefix a widened agent-only skill is emitted under, for its name and its directory. */
const AGENT_ONLY_PREFIX = 'agent-only-';

/** The longest skill name a host accepts (spec section 5.1). */
const MAX_SKILL_NAME_LENGTH = 64;

/** Skill name grammar: lowercase letters and digits, in groups joined by single hyphens. */
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * How the prefix fallback is reported: a projection whose fidelity list is `[widened]`. The
 * author's `audience-fallback: widen` counts as the opt-in that spec section 3 requires of a
 * projection without evaluation evidence.
 *
 * The implementation value of an author-chosen substitution is an open question (spec section 9,
 * "The implementation value of author-chosen and build-time substitutions"). This constant is the
 * only place that answers it; change it here when the question is settled.
 */
const PREFIX_FALLBACK_REPORT = {
  implementation: 'projection',
  fidelity: ['widened'],
} as const satisfies Pick<FeatureOutcome, 'implementation' | 'fidelity'>;

/** How each host is named in a diagnostic. */
const HOST_LABELS: Readonly<Record<HostId, string>> = {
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

/** The path, inside a skill's directory, of the Codex file that carries the invocation policy. */
const CODEX_POLICY_FILE = 'agents/openai.yaml';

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
      /** The grid's description of why the host cannot honour the audience. */
      readonly mechanism: string;
    }
  | { readonly kind: 'prefix'; readonly mechanism: string };

/**
 * Chooses between leaving an agent-only skill out and keeping it under the prefix, on a host that
 * cannot hide it. This is the single place where the author's fallback meets the conditional-read
 * projection.
 *
 * `omit` never widens: the skill is reached through the conditional-read projection where the grid
 * enables it for the host, and is left out otherwise. `widen` selects the prefix.
 *
 * Two combinations have no answer yet and throw rather than pick one:
 *
 * - `widen` on a host where the conditional-read projection is enabled. Which of the two applies is
 *   an open question (spec section 9, "Which applies where the conditional-read projection is
 *   enabled for a host and a skill declares `audience-fallback: widen`").
 * - `omit` on such a host. The spec calls for the projection, which this package does not build
 *   yet; leaving the skill out instead would silently contradict the spec.
 *
 * Neither is reachable with the grid as shipped: the projection is not enabled on any host that
 * lacks a native agent-only control.
 */
export function resolveAgentOnlyFallback(
  fallback: SkillAudienceFallback,
  conditionalReadEnabled: boolean,
  host: HostId,
): 'omit' | 'prefix' {
  if (conditionalReadEnabled) {
    if (fallback === 'widen') {
      throw new Error(
        `An agent-only skill declares audience-fallback: widen, and the conditional-read ` +
          `projection is enabled for ${HOST_LABELS[host]}. The unified model does not yet say ` +
          `which of the two applies (section 9), so the build cannot choose.`,
      );
    }
    throw new Error(
      `The conditional-read projection is enabled for ${HOST_LABELS[host]}, so an agent-only ` +
        `skill must be reached through it there (unified model, section 5.1), but this package ` +
        `cannot build that projection yet.`,
    );
  }
  return fallback === 'widen' ? 'prefix' : 'omit';
}

/**
 * Decides what to build for one declared audience on one host, from the grid alone.
 *
 * A host form the grid marks as needing the author's choice is treated as not available by default,
 * since no declaration exists to make that choice. The grid records no projection for an audience
 * today; one would need building here first, so it is reported as an error rather than ignored.
 */
export function decideAudience(
  grid: Grid,
  host: HostId,
  declaration: SkillAudienceDeclaration,
): AudienceDecision {
  const feature = AUDIENCE_FEATURES[declaration.audience];
  const { support, enabledByDefault } = skillSupport(grid, host, feature, EMITTED_SKILL_SCOPE);
  const { mechanism } = support;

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
    return { kind: 'omit', mechanism };
  }

  const conditionalRead = skillSupport(grid, host, 'conditionalRead', EMITTED_SKILL_SCOPE);
  const fallback = resolveAgentOnlyFallback(
    declaration.fallback,
    conditionalRead.enabledByDefault,
    host,
  );
  return { kind: fallback, mechanism };
}

/** One authored skill, as the transform needs it. */
export interface SourceSkill {
  /** The skill's directory, relative to the plugin's root, such as `skills/release-notes`. */
  readonly dir: string;
  /** The skill's name: its frontmatter `name`, or its directory's name when that is missing. */
  readonly name: string;
  /** The parsed `SKILL.md`. */
  readonly file: SkillFile;
  /** The declared audience, or `undefined` when the declaration cannot be used as written. */
  readonly declaration: SkillAudienceDeclaration | undefined;
  /** The skill's existing `agents/openai.yaml`, when it has one. */
  readonly codexPolicyFile: string | undefined;
}

/** What the audience transform produced for one host. */
export interface HostAudienceResult {
  readonly changes: readonly HostFileChange[];
  readonly outcomes: readonly FeatureOutcome[];
  readonly findings: readonly Finding[];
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

function baseName(dir: string): string {
  return dir.slice(dir.lastIndexOf('/') + 1);
}

function parentDir(dir: string): string {
  return dir.slice(0, dir.lastIndexOf('/') + 1);
}

/** A copy of the skill's `SKILL.md` without the source keys, with any further edits applied. */
function renderHostSkillFile(
  skill: SourceSkill,
  edits: { readonly name?: string; readonly key?: { key: string; value: boolean } },
): string {
  const { frontmatter, body } = skill.file;
  if (frontmatter === undefined) return body;
  const copy = frontmatter.clone();
  for (const key of SOURCE_KEYS) copy.delete(key);
  if (edits.name !== undefined) copy.set('name', edits.name);
  if (edits.key !== undefined) copy.set(edits.key.key, edits.key.value);
  return renderSkillFile({ frontmatter: copy, body });
}

/**
 * The content of `agents/openai.yaml` with implicit invocation turned off, keeping whatever else
 * an existing file states. Returns `undefined` when the existing file already says so, and a
 * problem when the existing file cannot be edited safely.
 */
function codexPolicyFileContent(
  existing: string | undefined,
): { readonly content: string | undefined } | { readonly problem: string } {
  const document = parseDocument(existing ?? '');
  const firstError = document.errors[0];
  if (firstError !== undefined) {
    return { problem: `is not valid YAML: ${firstError.message}` };
  }
  try {
    if (document.getIn(['policy', 'allow_implicit_invocation']) === false) {
      return { content: undefined };
    }
    document.setIn(['policy', 'allow_implicit_invocation'], false);
  } catch {
    return { problem: 'does not hold a mapping at `policy`' };
  }
  return { content: document.toString({ lineWidth: 0 }) };
}

/**
 * Projects every skill's audience onto one host.
 *
 * `host` is the grid's identifier for the host, or `undefined` for a host the grid does not
 * describe. For the latter only the source keys are removed and nothing is reported (spec section
 * 4.2: those hosts are re-expressed against the model later).
 *
 * For a host the grid describes, the result holds one outcome per skill with a usable declaration.
 * A skill whose declaration cannot be used is left out of the host's output without an outcome: its
 * intended audience is unknown, and emitting it could widen that audience. The reader of the
 * declaration reports why.
 *
 * A `hard` finding means the build fails for this host (spec section 5.1); the skill it concerns
 * is then reported as left out.
 */
export function projectAudienceForHost(
  grid: Grid,
  host: HostId | undefined,
  skills: readonly SourceSkill[],
  plugin: string,
): HostAudienceResult {
  if (host === undefined) {
    return { changes: skills.flatMap(sourceKeyRemoval), outcomes: [], findings: [] };
  }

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

    if (decision.kind === 'omit') {
      const finding = makeFinding(
        'soft',
        'skill-audience-omitted',
        skill,
        `left out, because ${label} cannot enforce ${phrase}. ${decision.mechanism}`,
        declaration.audience === 'agent'
          ? `confirm the plugin still works on ${label} without this skill, or set audience-fallback: widen to keep it there under the "${AGENT_ONLY_PREFIX}" prefix`
          : `confirm the plugin still works on ${label} without this skill`,
      );
      return {
        skill,
        emitted: false,
        outputName: skill.name,
        prefixed: false,
        outcome: leftOut(skill, finding),
      };
    }

    if (decision.kind === 'prefix') {
      const outputName = `${AGENT_ONLY_PREFIX}${skill.name}`;
      const finding = makeFinding(
        'soft',
        'skill-audience-widened',
        skill,
        `emitted as "${outputName}". The prefix signals that the skill is meant for the agent, but users can still invoke it there. ${decision.mechanism}`,
        `remove audience-fallback: widen to leave the skill out of ${label} instead`,
      );
      return {
        skill,
        emitted: true,
        outputName,
        prefixed: true,
        outcome: { ...outcomeBase(skill), ...PREFIX_FALLBACK_REPORT, findings: [finding] },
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
      const policy = codexPolicyFileContent(skill.codexPolicyFile);
      if ('problem' in policy) {
        plan.emitted = false;
        plan.outcome = leftOut(
          skill,
          makeFinding(
            'hard',
            'schema-invalid',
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

  checkPrefixedNames(plans, (skill, message, hint) =>
    leftOut(skill, makeFinding('hard', 'skill-audience-prefix-invalid', skill, message, hint)),
  );

  const outcomes = plans.flatMap((plan) => (plan.outcome === undefined ? [] : [plan.outcome]));
  return {
    changes: plans.flatMap(planChanges),
    outcomes,
    findings: outcomes.flatMap((outcome) => outcome.findings),
  };
}

/**
 * Applies the build failures of the prefix fallback (spec section 5.1): a prefixed name must still
 * be a valid skill name, fit in 64 characters, and not be the name or directory of another skill in
 * the same host's output. A skill that fails is taken out of the output and reported as left out,
 * with a `hard` finding for each rule it breaks.
 */
function checkPrefixedNames(
  plans: SkillPlan[],
  failure: (skill: SourceSkill, message: string, hint: string) => FeatureOutcome,
): void {
  const emitted = plans.filter((plan) => plan.emitted);
  const failures = new Map<SkillPlan, FeatureOutcome[]>();
  const fail = (plan: SkillPlan, message: string, hint: string): void => {
    failures.set(plan, [...(failures.get(plan) ?? []), failure(plan.skill, message, hint)]);
  };
  const renameHint = `rename the skill, or remove audience-fallback: widen to leave it out of this host instead`;

  for (const plan of emitted) {
    if (!plan.prefixed) continue;
    const { outputName } = plan;
    if (!SKILL_NAME_RE.test(outputName)) {
      fail(
        plan,
        `the prefixed name "${outputName}" is not a valid skill name: names use lowercase letters, digits and single hyphens`,
        renameHint,
      );
    }
    if (outputName.length > MAX_SKILL_NAME_LENGTH) {
      fail(
        plan,
        `the prefixed name "${outputName}" is ${String(outputName.length)} characters long, over the ${String(MAX_SKILL_NAME_LENGTH)}-character limit for a skill name`,
        `shorten the skill's name to ${String(MAX_SKILL_NAME_LENGTH - AGENT_ONLY_PREFIX.length)} characters or fewer, or remove audience-fallback: widen to leave it out of this host instead`,
      );
    }
    for (const other of emitted) {
      if (other === plan) continue;
      const otherDirName = other.prefixed ? other.outputName : baseName(other.skill.dir);
      if (other.outputName === outputName || otherDirName === outputName) {
        fail(
          plan,
          `the prefixed name "${outputName}" conflicts with skill "${other.skill.name}" (${other.skill.dir}), which has that name in this host's output`,
          renameHint,
        );
      }
    }
  }

  for (const [plan, outcomes] of failures) {
    const first = outcomes[0];
    if (first === undefined) continue;
    plan.emitted = false;
    plan.outcome = { ...first, findings: outcomes.flatMap((outcome) => outcome.findings) };
  }
}

/** The changes that carry one planned skill into a host's output. */
function planChanges(plan: SkillPlan): HostFileChange[] {
  const { skill } = plan;
  if (!plan.emitted) return [{ kind: 'remove', path: skill.dir }];

  const changes: HostFileChange[] = [];
  let dir = skill.dir;
  if (plan.prefixed) {
    dir = `${parentDir(skill.dir)}${plan.outputName}`;
    changes.push({ kind: 'move', from: skill.dir, to: dir });
  }
  const content = renderHostSkillFile(skill, {
    ...(plan.prefixed ? { name: plan.outputName } : {}),
    ...(plan.frontmatterKey !== undefined ? { key: plan.frontmatterKey } : {}),
  });
  if (content !== renderSkillFile(skill.file)) {
    changes.push({ kind: 'write', path: `${dir}/SKILL.md`, content });
  }
  if (plan.policyFileContent !== undefined) {
    changes.push({
      kind: 'write',
      path: `${dir}/${CODEX_POLICY_FILE}`,
      content: plan.policyFileContent,
    });
  }
  return changes;
}

/** For a host outside the grid: the skill's `SKILL.md` without the source keys, when it has any. */
function sourceKeyRemoval(skill: SourceSkill): HostFileChange[] {
  const { frontmatter } = skill.file;
  if (frontmatter === undefined || !SOURCE_KEYS.some((key) => frontmatter.has(key))) return [];
  return [
    { kind: 'write', path: `${skill.dir}/SKILL.md`, content: renderHostSkillFile(skill, {}) },
  ];
}
