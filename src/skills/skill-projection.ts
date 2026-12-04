/**
 * Skill projection for one host: the composition of the transforms that carry a plugin's skills to
 * it.
 *
 * Two transforms edit a skill's files. The frontmatter transform decides what the host does with
 * each key the author wrote; the audience transform decides whether the skill is part of the host's
 * output, under which name, and with which audience control. Both can change `SKILL.md` and
 * `agents/openai.yaml`, so each skill gets one draft for the host that both edit in turn, the
 * frontmatter transform first. Once every skill's draft is done, the prefixed names are checked
 * against each other, and the drafts are rendered once into the host's changes, each file written
 * once with every transform's edits.
 *
 * What is reported about a skill's keys applies only where the skill is part of the host's output;
 * a skill the audience transform leaves out has no frontmatter there to report on. The exception is
 * a skill left out because of a key: it is reported as left out with the frontmatter transform's
 * `hard` findings, and the key's outcome is reported.
 *
 * A target the unified model does not cover yet gets the audience transform alone: nothing records
 * what such a target does with a key, so the keys of the skills it keeps are left as the author
 * wrote them.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 4.2, 5.1 and 5.3
 */

import type { Finding } from '../findings.js';
import type { HostFileChange } from '../host-file-change.js';
import type { FeatureOutcome } from '../outcome-report.js';
import { applyPrefixedNameChecks, projectAudience } from './audience-transform.js';
import { projectFrontmatter } from './frontmatter-transform.js';
import { createDraft, HOST_LABELS } from './model.js';
import type { ProjectionContext, SkillTransform, SourceSkill } from './model.js';
import { renderDrafts } from './skill-renames.js';

/** What the skill transforms produced for one host. */
export interface HostSkillsResult {
  /** The changes that turn the authored skills into the host's form, in the order to apply them. */
  readonly changes: readonly HostFileChange[];
  /** Audience outcomes for every skill, then the outcomes of removed and relocated keys. */
  readonly outcomes: readonly FeatureOutcome[];
  /** Every finding about the host, including those attached to `outcomes`. */
  readonly findings: readonly Finding[];
}

/** The transforms every skill goes through for a host, in order. */
const SKILL_TRANSFORMS: readonly SkillTransform[] = [projectFrontmatter, projectAudience];

/**
 * Projects every skill onto the host of `context`.
 *
 * A key that is kept because the grid records nothing about it on the host is reported as one
 * `soft` finding per key, naming the skills that state it.
 */
export function projectSkillsForHost(
  skills: readonly SourceSkill[],
  context: ProjectionContext,
): HostSkillsResult {
  const drafts = skills.map(createDraft);
  for (const draft of drafts) {
    for (const transform of SKILL_TRANSFORMS) transform(draft, context);
  }
  applyPrefixedNameChecks(drafts, context);
  const changes = renderDrafts(drafts);

  const unrecorded: Finding[] = [];
  if (context.host.kind === 'grid') {
    const skillsByUnrecordedKey = new Map<string, string[]>();
    for (const draft of drafts) {
      for (const key of draft.keys.unrecordedKeys) {
        skillsByUnrecordedKey.set(key, [
          ...(skillsByUnrecordedKey.get(key) ?? []),
          draft.source.name,
        ]);
      }
    }
    const label = HOST_LABELS[context.host.id];
    for (const [key, names] of skillsByUnrecordedKey) {
      unrecorded.push({
        severity: 'soft',
        code: 'skill-frontmatter-unrecorded',
        plugin: context.plugin,
        message: `frontmatter key "${key}" on ${label}: kept as written, because what ${label} does with a key it is not known to read is not established (stated by ${names.map((name) => `"${name}"`).join(', ')})`,
        hint: `check that ${label} loads a skill that states "${key}"`,
      });
    }
  }

  return {
    changes,
    outcomes: [
      ...drafts.flatMap((draft) =>
        draft.audience.outcome === undefined ? [] : [draft.audience.outcome],
      ),
      ...drafts.flatMap((draft) => draft.keys.outcomes),
    ],
    findings: [
      ...drafts.flatMap((draft) => draft.audience.findings),
      ...drafts.flatMap((draft) => draft.audience.conflicts),
      ...drafts.flatMap((draft) => draft.keys.findings),
      ...unrecorded,
    ],
  };
}
