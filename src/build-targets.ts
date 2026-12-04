/**
 * The build targets this package knows, described once each.
 *
 * {@link TARGETS} is the one place that says, for every {@link HostTarget}, how the unified model
 * treats it and what the capability grid calls it. Everything else about a target is read from
 * there: the unified model's host for it ({@link hostForTarget}), and the host the skill transforms
 * project onto (`AudienceHost` in `skills/model.ts`, which adds what the grid records about a
 * source-installed target).
 *
 * @see ../docs/specs/unified-model.md sections 4.2 and 7
 */

import { NON_HOST_TARGET_IDS } from './capability-grid/schema.js';
import type { HostId } from './capability-grid/schema.js';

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
 * How the unified model treats one build target. A target the model covers is named by its grid
 * host, and diagnostics use that host's label; a target the model does not cover yet carries the
 * label diagnostics use for it.
 */
export type BuildTarget =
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
       * a restricted skill is kept and reported instead. Why omission cannot work there is recorded
       * in the capability grid, not here.
       */
      readonly kind: 'source-installed';
      /** How the host is named in a diagnostic. */
      readonly label: string;
    };

/**
 * Every build target, and how it stands in the unified model.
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
export const TARGETS: Readonly<Record<HostTarget, BuildTarget>> = {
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

/** Throws unless `target` is one of {@link HostTarget}; callers may pass untyped input. */
export function assertHostTarget(target: string): asserts target is HostTarget {
  if (!Object.hasOwn(TARGETS, target)) {
    throw new Error(`Unknown host target: ${target}`);
  }
}

/**
 * The unified model's host for a target: the capability grid's id for it (`claude-code`, `codex`),
 * which is `HostProjection.host` and the `host` of every outcome reported for that target.
 * `undefined` for a target the model does not cover yet. The mapping is the table on
 * {@link HostTarget}.
 *
 * @throws If `target` is not one of {@link HostTarget}.
 *
 * @beta
 */
export function hostForTarget(target: HostTarget): string | undefined {
  assertHostTarget(target);
  const entry = TARGETS[target];
  return entry.kind === 'grid' ? entry.id : undefined;
}
