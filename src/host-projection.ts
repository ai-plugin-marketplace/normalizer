/**
 * Host projection: the one entry point that carries a plugin's authored features to each target
 * it is built for, and reports how each feature fared.
 *
 * A build calls {@link projectPluginForHosts} once per plugin. For every target it returns the file
 * changes that turn the authored source into that target's form, one outcome per authored feature,
 * and the findings behind any loss. It reads the plugin's source and writes nothing, so a build can
 * apply the changes and a freshness check can compare against them from the same result.
 *
 * The features it projects today are the skill audience declarations (unified model, section 5.1)
 * and the other frontmatter keys of a skill (section 5.3), and portable hooks (section 6.7).
 * Further features of the model are added behind this same call: they
 * contribute more changes, outcomes and findings to the same result, which is why the input and the
 * result are objects that can gain fields.
 *
 * What each host supports is read from the capability grid. The grid, and the individual transforms
 * this module composes, are internal to the package.
 *
 * @see ../docs/specs/unified-model.md sections 4, 4.1, 4.2, 5.1, 5.3 and 7
 */

import * as path from 'node:path';

import { loadCapabilityGrid, targetGap } from './capability-grid/lookup.js';
import { NON_HOST_TARGET_IDS } from './capability-grid/schema.js';
import type { Grid, NonHostTargetId } from './capability-grid/schema.js';
import type { Finding } from './findings.js';
import { readHookSource } from './hooks/declaration.js';
import { projectHooksForHost } from './hooks/projection.js';
import type { HostFileChange } from './host-file-change.js';
import type { FeatureOutcome } from './outcome-report.js';
import { AUTHORED_RESTRICTIONS_HOST } from './skills/audience-transform.js';
import type { AudienceHost } from './skills/audience-transform.js';
import { projectSkillsForHost } from './skills/skill-projection.js';
import { readSourceSkills } from './skills/source-skills.js';

/**
 * A target a plugin can be built for, named as this package names its per-target modules. Most are
 * agent hosts; `open-plugins` and `vercel` are distribution formats.
 *
 * The unified model names hosts in its own terms, and outcomes use those names. The targets that
 * correspond to a host of the model are:
 *
 * | Target   | Host in the model |
 * | -------- | ----------------- |
 * | `claude` | `claude-code`     |
 * | `codex`  | `codex`           |
 *
 * The other targets (`cursor`, `gemini`, `kiro`, `open-plugins`, `vercel`) are not covered by the
 * model yet. {@link hostForTarget} answers this mapping in code.
 *
 * @beta
 */
export type HostTarget =
  'claude' | 'codex' | 'cursor' | 'gemini' | 'kiro' | 'open-plugins' | 'vercel';

/**
 * How each target stands in the unified model: the capability grid's host for it, or, for a target
 * the model does not cover yet, the name it has in diagnostics.
 *
 * The model's initial hosts are Claude Code, Codex, Claude.ai Chat and Claude.ai Cowork (section
 * 4.2). This package has no Claude.ai target, so the grid's two Claude.ai hosts are not reachable
 * from here. Cursor, Gemini CLI, Kiro, Open Plugins and Vercel Skills are re-expressed against the
 * model later: until then their output is the authored source without the source-only keys, no
 * outcome is reported for them, and a skill whose restriction they cannot enforce is left out with a
 * warning.
 *
 * Vercel Skills is the named exception: it installs a plugin's skills by scanning the authored
 * source, so a skill the build leaves out would still be installed. It is the one
 * `source-installed` target, where a restricted skill is kept with a warning that the restriction
 * cannot be honoured there. The capability grid records that gap, with its evidence, in its section
 * for targets that are not hosts; the warning quotes it from there.
 *
 * The other frontmatter keys of a skill are left as written on all of these targets.
 */
const AUDIENCE_HOSTS: Readonly<Record<HostTarget, TargetModel>> = {
  claude: { kind: 'grid', id: 'claude-code' },
  codex: { kind: 'grid', id: 'codex' },
  cursor: { kind: 'uncovered', label: 'Cursor' },
  gemini: { kind: 'uncovered', label: 'Gemini CLI' },
  kiro: { kind: 'uncovered', label: 'Kiro' },
  'open-plugins': { kind: 'uncovered', label: 'Open Plugins' },
  vercel: { kind: 'source-installed', label: 'Vercel Skills' },
};

/** Every target outside the grid's hosts is a target of this package. */
NON_HOST_TARGET_IDS satisfies readonly HostTarget[];

/**
 * How a target stands in the model before the grid is read: a source-installed target's gap comes
 * from the grid, not from this table.
 */
type TargetModel =
  | Exclude<AudienceHost, { readonly kind: 'source-installed' }>
  | { readonly kind: 'source-installed'; readonly label: string };

function isNonHostTarget(target: HostTarget): target is NonHostTargetId {
  return (NON_HOST_TARGET_IDS as readonly string[]).includes(target);
}

/**
 * The audience host for a target, with a source-installed target's gap read from the grid.
 *
 * @throws If the grid records no audience gap for a target this table marks as source-installed;
 *   the table and the grid would then disagree about why its restrictions cannot be honoured.
 */
function audienceHostFor(grid: Grid, target: HostTarget): AudienceHost {
  const model = AUDIENCE_HOSTS[target];
  if (model.kind !== 'source-installed') return model;
  const recorded = isNonHostTarget(target) ? targetGap(grid, target, 'skills.audience') : undefined;
  if (recorded === undefined) {
    throw new Error(
      `The capability grid records no skills.audience gap for ${model.label}, which installs from the authored source.`,
    );
  }
  return { ...model, gap: recorded.gap };
}

/** Throws unless `target` is one of {@link HostTarget}; callers may pass untyped input. */
function assertHostTarget(target: string): asserts target is HostTarget {
  if (!Object.hasOwn(AUDIENCE_HOSTS, target)) {
    throw new Error(`Unknown host target: ${target}`);
  }
}

/**
 * The unified model's host for a target: the capability grid's id for it (`claude-code`, `codex`),
 * which is {@link HostProjection.host} and the `host` of every {@link FeatureOutcome} reported for
 * that target. `undefined` for a target the model does not cover yet. The mapping is the table on
 * {@link HostTarget}.
 *
 * @throws If `target` is not one of {@link HostTarget}.
 *
 * @beta
 */
export function hostForTarget(target: HostTarget): string | undefined {
  assertHostTarget(target);
  const audienceHost = AUDIENCE_HOSTS[target];
  return audienceHost.kind === 'grid' ? audienceHost.id : undefined;
}

/**
 * What to project: one plugin's authored source, and the targets it is built for.
 *
 * @beta
 */
export interface PluginProjectionInput {
  /** Absolute path of the plugin's authored source directory. It must exist. */
  readonly pluginDir: string;
  /** The targets the plugin is built for. Each is reported once, in the order first given. */
  readonly targets: readonly HostTarget[];
  /** The plugin's name, used to scope findings. Defaults to the directory's name. */
  readonly plugin?: string;
}

/**
 * How a plugin's authored features reach one target.
 *
 * @beta
 */
export interface HostProjection {
  /** The target. */
  readonly target: HostTarget;
  /**
   * The unified model's name for this target's host (`claude-code`, `codex`), which is the `host`
   * of every outcome below; {@link hostForTarget} gives it for a target. Absent for a target the
   * model does not cover yet.
   */
  readonly host?: string;
  /**
   * The changes that turn the authored source into this target's form, in the order to apply them;
   * see {@link HostFileChange} for what each change means. An empty list means the authored source
   * is already this target's form.
   */
  readonly changes: readonly HostFileChange[];
  /**
   * One outcome per authored feature and subject. Today: one per skill that states a usable
   * audience, including the default, with the feature `skills.audience`; and one per frontmatter
   * key that is removed or relocated on this host, with the feature `skills.frontmatter`. An
   * audience outcome's subject is the skill's name; a frontmatter outcome's is `<skill>#<key>`,
   * the key as the author wrote it. A frontmatter key that stays in `SKILL.md` has no outcome.
   * Hook outcomes use `hooks.<moment>` with the authored hook id as subject.
   * Empty for a target the model does not cover yet; for those, `changes` leaves out restricted
   * skills and removes source-only keys, and `findings` reports each skill left out.
   */
  readonly outcomes: readonly FeatureOutcome[];
  /**
   * Every finding about this target, including those attached to `outcomes`. A `hard` finding
   * means the build fails for this target and `changes` must not be applied; `soft` findings are
   * warnings.
   */
  readonly findings: readonly Finding[];
}

/**
 * The result of projecting one plugin onto the targets it is built for.
 *
 * @beta
 */
export interface PluginProjection {
  /** One entry per target, in the order the targets were first given. */
  readonly hosts: readonly HostProjection[];
  /**
   * Findings about the authored source itself, independent of any target: for example a skill
   * whose audience declaration states an unrecognised value, or a `SKILL.md` that cannot be read.
   * A `hard` finding here means the source cannot be built for any target as written.
   */
  readonly findings: readonly Finding[];
}

/**
 * Projects a plugin's authored features onto each target it is built for.
 *
 * Returns, per target, the file changes that produce its form, the outcome of each feature, and the
 * findings. Nothing is written.
 *
 * **Layout.** A skill is `skills/<name>/SKILL.md` under `pluginDir`; `<name>` may be a link that
 * resolves inside the plugin. A `SKILL.md` anywhere else is not projected. When such a file states
 * an audience, that is a `hard` finding where a host loads it as a skill (at the plugin's root,
 * nested deeper under `skills/`, or in a directory a host manifest's `skills` field names) and a
 * warning elsewhere. A skill that cannot be read safely (unreadable or malformed frontmatter, a
 * link out of the plugin, two entries that are one directory) is a `hard` finding and is left
 * untouched.
 *
 * **Skill audience** (unified model, section 5.1):
 *
 * - The `audience` and `audience-fallback` keys are removed from every target's output.
 * - Where the host has its own control for the declared audience, that control is emitted, unless
 *   the capability grid records a failed evaluation of it. Then the control is not used, a warning
 *   names the grid statement, the host and the evaluation, and the skill is handled as on a host
 *   with no control.
 * - Where it has none, the skill is left out of that host with a warning, or, for an agent-only
 *   skill declaring `audience-fallback: widen`, kept under the `agent-only-` prefix. The prefixed
 *   name must be a valid skill name of at most 64 characters that nothing else in that host's
 *   `skills/` has; otherwise the build fails for that host.
 * - Where the capability grid enables the conditional-read projection for a host that cannot hide
 *   an agent-only skill, the projection applies whatever the fallback, since `widen` replaces
 *   omission only. This package cannot build that projection yet, so the build fails for that host
 *   with a `hard` finding naming the skill. The grid shipped with this package enables it on no
 *   such host.
 * - A skill whose declaration cannot be used as written is reported in the result's own
 *   `findings` and is left out of every host the model covers.
 * - On a target the model does not cover yet, a skill restricted to the user or to the agent, or
 *   whose declaration cannot be used, is left out with a warning that names the skill and the
 *   target. Vercel Skills is the exception: it installs skills from the authored source, so the
 *   skill cannot be left out there; it stays, with a warning that its restriction cannot be
 *   honoured on Vercel.
 *
 * **Other frontmatter keys** (unified model, section 5.3). On a host the model covers, each key an
 * author wrote is kept, removed or relocated as that host requires:
 *
 * - Claude Code keeps every key.
 * - Codex keeps every key but `disable-model-invocation`, which it does not read. A value that
 *   states true, in any of the boolean forms Claude Code accepts, is carried to
 *   `agents/openai.yaml` beside the skill as `policy.allow_implicit_invocation: false`, and the key
 *   is taken out of `SKILL.md`. A value that states false is left in place. An existing
 *   `agents/openai.yaml` keeps its other content, and is written once when the declared audience
 *   changes it too.
 * - An `agents/openai.yaml` that itself states `policy.allow_implicit_invocation: true` is the
 *   statement about Codex and is kept, against the key, with a warning. A declared
 *   `audience: user` overrides the file.
 * - A key a host does not accept is removed with a warning.
 * - A key that restricts the skill (`disallowed-tools`, `paths`, `disable-model-invocation`,
 *   `user-invocable`) is never lost silently. Where a host does not accept it, or its relocation
 *   cannot be written (an `agents/openai.yaml` that cannot be edited), the skill is left out of
 *   that host and the build fails for it. Where a host keeps the key but does not read it, as
 *   Codex does with `paths`, `disallowed-tools` and `user-invocable`, the restriction does not
 *   apply there, and that is a warning. No host this package targets removes a key today.
 * - On a target the model does not cover yet, the keys are left as written.
 *
 * **Limitations.**
 *
 * - On a target the model does not cover yet, a key that restricts a skill is reported only for
 *   `disable-model-invocation` and `user-invocable`, and only when Claude Code is targeted too and
 *   restricts a skill that target does not.
 * - A skill that is renamed or left out on a host may still be referred to there: by name in other
 *   skills' text or its own, and in relative paths such as `../review/scripts/check.sh`. Those
 *   references are not rewritten or reported.
 * - Whether a skill's name matches its directory is left to the host validators.
 *
 * @throws If `pluginDir` is not an existing directory, or a target is not one of
 *   {@link HostTarget}.
 * @throws If the capability grid records a relocation of a frontmatter key that this package cannot
 *   write. The grid shipped with this package records none it cannot write.
 *
 * @beta
 */
// TODO: render invocation references per host and report broken ones (unified model section 5.2),
// once the marker syntax is decided (section 9). Until then a renamed or left-out skill can leave
// dangling references in a host's output.
export function projectPluginForHosts(input: PluginProjectionInput): PluginProjection {
  const plugin = input.plugin ?? path.basename(input.pluginDir);
  const targets = [...new Set(input.targets)];
  for (const target of targets) {
    assertHostTarget(target);
  }

  const grid = loadCapabilityGrid();
  const { skills, entries, findings } = readSourceSkills(input.pluginDir, plugin);
  const hookSource = readHookSource(input.pluginDir, plugin);
  const targetedHookHosts = targets
    .map(hostForTarget)
    .filter((host): host is string => host !== undefined);

  const restrictingHostTargeted = targets.some((target) => {
    const audienceHost = AUDIENCE_HOSTS[target];
    return audienceHost.kind === 'grid' && audienceHost.id === AUTHORED_RESTRICTIONS_HOST;
  });

  const hosts = targets.map((target): HostProjection => {
    const audienceHost = audienceHostFor(grid, target);
    const projected = projectSkillsForHost(
      grid,
      audienceHost,
      skills,
      entries,
      plugin,
      restrictingHostTargeted,
    );
    const host = hostForTarget(target);
    if ((host === 'claude-code' || host === 'codex') && hookSource.kind === 'portable') {
      const hookProjection = projectHooksForHost(
        input.pluginDir,
        plugin,
        grid,
        host,
        hookSource.hooks,
        targetedHookHosts,
      );
      return {
        target,
        host,
        changes: [...projected.changes, ...hookProjection.changes],
        outcomes: [...projected.outcomes, ...hookProjection.outcomes],
        findings: [...projected.findings, ...hookProjection.findings],
      };
    }
    return { target, ...(host === undefined ? {} : { host }), ...projected };
  });

  return { hosts, findings: [...findings, ...hookSource.findings] };
}
