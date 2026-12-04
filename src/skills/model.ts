/**
 * The shared vocabulary of the skill transforms: the authored skill as the reader hands it on, the
 * host a projection is for, and the per-host draft every transform edits.
 *
 * A skill is read once and projected onto every targeted host. The authored form, {@link
 * SourceSkill}, is never changed. For each host the composition makes one {@link HostSkillDraft} per
 * skill, runs every transform over it in turn, and renders the drafts once into the host's file
 * changes. A transform says what it decided by editing the draft, and nowhere else.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 4, 5.1 and 5.3
 */

import type { Document } from 'yaml';

import type { Grid, HostId, SkillScope } from '../capability-grid/schema.js';
import type { Finding } from '../findings.js';
import type { FeatureOutcome } from '../outcome-report.js';
import type { SkillAudienceDeclaration } from './audience.js';
import { removeFrontmatterKey } from './skill-file.js';
import type { SkillFile } from './skill-file.js';

/** The source-only frontmatter keys, removed from every host's output (spec section 5.3). */
export const SOURCE_KEYS = ['audience', 'audience-fallback'] as const;

/**
 * The scope every lookup uses. This package emits plugins, so a skill it emits is always one
 * installed with a plugin; some host facts differ for a skill that lives in a project.
 */
export const EMITTED_SKILL_SCOPE: SkillScope = 'plugin';

/** How each host is named in a diagnostic. */
export const HOST_LABELS: Readonly<Record<HostId, string>> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'claude-ai-chat': 'Claude.ai Chat',
  'claude-ai-cowork': 'Claude.ai Cowork',
};

/**
 * A copy of a frontmatter document without the source keys: what a host's `SKILL.md` starts from.
 * The given document is not changed.
 */
export function withoutSourceKeys(frontmatter: Document): Document {
  const copy = frontmatter.clone();
  for (const key of SOURCE_KEYS) removeFrontmatterKey(copy, key);
  return copy;
}

/** Whether the skill's frontmatter states either source key. */
export function statesSourceKey(skill: SourceSkill): boolean {
  const { frontmatter } = skill.file;
  return frontmatter !== undefined && SOURCE_KEYS.some((key) => frontmatter.has(key));
}

/**
 * A skill's existing `agents/openai.yaml`, as far as the reader could establish it.
 *
 * - `absent`: there is none, and one can be generated at that path.
 * - `file`: a regular file inside the plugin, with its text.
 * - `unusable`: something is at or on the way to that path that cannot be edited or replaced
 *   safely (a directory, a link, an unreadable file); `problem` completes the sentence
 *   "`<path>` ...".
 */
export type CodexPolicyFileSource =
  | { readonly kind: 'absent' }
  | { readonly kind: 'file'; readonly content: string }
  | { readonly kind: 'unusable'; readonly problem: string };

/** One authored skill, as the reader found it. No transform changes it. */
export interface SourceSkill {
  /** The skill's directory, relative to the plugin's root, such as `skills/release-notes`. */
  readonly dir: string;
  /**
   * The skill's name: its frontmatter `name`, or its directory's name when that is missing.
   * Whether the name matches the directory is the host validators' concern, not the transforms'.
   */
  readonly name: string;
  /** The parsed `SKILL.md`. */
  readonly file: SkillFile;
  /** The declared audience, or `undefined` when the declaration cannot be used as written. */
  readonly declaration: SkillAudienceDeclaration | undefined;
  /** The skill's existing `agents/openai.yaml`. */
  readonly codexPolicyFile: CodexPolicyFileSource;
  /**
   * The frontmatter without the source keys, written as YAML text, when the reader wrote it to
   * check that it can be: what a host's `SKILL.md` holds when nothing else changes it.
   */
  readonly hostFrontmatterText?: string;
}

/** The host a projection is for, as the skill transforms need to know it. */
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
       * a restricted skill is kept and reported instead.
       */
      readonly kind: 'source-installed';
      /** How the host is named in a diagnostic. */
      readonly label: string;
      /** The recorded gap that makes omission impossible there, as a sentence for diagnostics. */
      readonly gap: string;
    };

/** What every skill transform knows about the host and plugin it projects onto. */
export interface ProjectionContext {
  readonly grid: Grid;
  readonly host: AudienceHost;
  /** The plugin's name, as findings name it. */
  readonly plugin: string;
  /**
   * The name of everything directly under the plugin's `skills/` directory, readable skill or not,
   * so that a renamed skill is never moved onto something that is already there.
   */
  readonly skillsEntries: readonly string[];
  /**
   * Whether Claude Code is among the plugin's targets, which decides whether a hand-written Claude
   * Code key is worth a warning on another host.
   */
  readonly restrictingHostTargeted: boolean;
}

/**
 * Whether a skill is part of the host's output: `emitted`, or left out with the findings that say
 * why. The findings of a skill left out because of its frontmatter keys travel here, and are
 * reported once, with the skill's audience outcome.
 */
type SkillStatus = 'emitted' | { readonly leftOut: readonly Finding[] };

/** What the frontmatter transform reports about one skill's keys on one host. */
interface KeyReport {
  /** One outcome per key that was removed or relocated, or that left the skill out. */
  readonly outcomes: readonly FeatureOutcome[];
  /** Findings about the keys, other than those that left the skill out (see {@link SkillStatus}). */
  readonly findings: readonly Finding[];
  /** Keys kept because the grid records nothing about them on the host. */
  readonly unrecordedKeys: readonly string[];
}

/** What the audience transform reports about one skill on one host. */
interface AudienceReport {
  /** The audience outcome; hosts the model does not cover yet report none. */
  outcome: FeatureOutcome | undefined;
  /** Findings about the skill's audience; on a grid host, those attached to `outcome`. */
  findings: readonly Finding[];
  /** Hand-written invocation keys that disagree with the declared audience. */
  conflicts: readonly Finding[];
}

/**
 * One skill as it is being built for one host. Each transform reads the source and what earlier
 * transforms left here, and records its own decisions here; only rendering turns a draft into file
 * changes.
 */
export interface HostSkillDraft {
  readonly source: SourceSkill;
  /**
   * The frontmatter of the host's `SKILL.md`, once a transform has made it differ from the
   * source's; `undefined` while it is as authored. The file is written exactly when this is set.
   */
  frontmatter: Document | undefined;
  /**
   * The text the host's frontmatter is written as (`frontmatter` without the source keys), when
   * it was already written while checking that it can be and nothing has changed it since;
   * rendering then uses it as is.
   */
  frontmatterText: string | undefined;
  /** New text for the skill's `agents/openai.yaml`; `undefined` when the file is not written. */
  policyFileContent: string | undefined;
  /** The skill's name, and its directory's name when it is renamed, in the host's output. */
  outputName: string;
  status: SkillStatus;
  keys: KeyReport;
  readonly audience: AudienceReport;
}

/** A transform's step for one skill on one host. */
export type SkillTransform = (draft: HostSkillDraft, context: ProjectionContext) => void;

/** A fresh draft of the skill for one host: as authored, emitted, with nothing reported yet. */
export function createDraft(source: SourceSkill): HostSkillDraft {
  return {
    source,
    frontmatter: undefined,
    frontmatterText: undefined,
    policyFileContent: undefined,
    outputName: source.name,
    status: 'emitted',
    keys: { outcomes: [], findings: [], unrecordedKeys: [] },
    audience: { outcome: undefined, findings: [], conflicts: [] },
  };
}
