/**
 * Skill projection for one host: the composition of the transforms that carry a plugin's skills to
 * it.
 *
 * Two transforms edit a skill's files. The frontmatter transform decides what the host does with
 * each key the author wrote; the audience transform decides whether the skill is part of the host's
 * output, under which name, and with which audience control. Both can change `SKILL.md` and
 * `agents/openai.yaml`, so they are chained through one in-memory form of each skill: the
 * frontmatter transform edits it first, and the audience transform, which owns the change list,
 * writes each file once from the result. Neither writes over the other.
 *
 * What is reported about a skill's keys applies only where the skill is part of the host's output;
 * a skill the audience transform leaves out has no frontmatter there to report on. The exception is
 * a skill left out because of a key: the frontmatter transform hands the audience transform the
 * `hard` findings, the skill is left out with them, and the key's outcome is reported.
 *
 * A target the unified model does not cover yet gets the audience transform alone: nothing records
 * what such a target does with a key, so the keys of the skills it keeps are left as the author
 * wrote them.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 4.2, 5.1 and 5.3
 */

import type { Grid } from '../capability-grid/schema.js';
import type { Finding } from '../findings.js';
import type { HostFileChange } from '../host-file-change.js';
import type { FeatureOutcome } from '../outcome-report.js';
import { HOST_LABELS, projectAudienceForHost } from './audience-transform.js';
import type { AudienceHost, SourceSkill } from './audience-transform.js';
import { projectFrontmatterForHost } from './frontmatter-transform.js';

/** What the skill transforms produced for one host. */
export interface HostSkillsResult {
  /** The changes that turn the authored skills into the host's form, in the order to apply them. */
  readonly changes: readonly HostFileChange[];
  /** Audience outcomes for every skill, then the outcomes of removed and relocated keys. */
  readonly outcomes: readonly FeatureOutcome[];
  /** Every finding about the host, including those attached to `outcomes`. */
  readonly findings: readonly Finding[];
}

/**
 * Projects every skill onto one host. The arguments are those of {@link projectAudienceForHost},
 * which this wraps.
 *
 * A key that is kept because the grid records nothing about it on the host is reported as one
 * `soft` finding per key, naming the skills that state it.
 */
export function projectSkillsForHost(
  grid: Grid,
  host: AudienceHost,
  skills: readonly SourceSkill[],
  skillsEntries: readonly string[],
  plugin: string,
  restrictingHostTargeted: boolean,
): HostSkillsResult {
  if (host.kind !== 'grid') {
    const { changes, outcomes, findings } = projectAudienceForHost(
      grid,
      host,
      skills,
      skillsEntries,
      plugin,
      restrictingHostTargeted,
    );
    return { changes, outcomes, findings };
  }

  const frontmatter = skills.map((skill) =>
    projectFrontmatterForHost(grid, host.id, skill, plugin),
  );
  const audience = projectAudienceForHost(
    grid,
    host,
    frontmatter.map((result) => result.skill),
    skillsEntries,
    plugin,
    restrictingHostTargeted,
  );
  const leftOut = new Set(audience.leftOut);
  const reportedByAudience = new Set(audience.findings);
  // A skill counts when it is in the output, or when it is out because of what the frontmatter
  // transform found. One that the audience leaves out for its own reasons does not.
  const emitted = frontmatter.filter((result) => {
    if (!leftOut.has(result.skill.dir)) return true;
    const [failure] = result.skill.leftOutFindings ?? [];
    return failure !== undefined && reportedByAudience.has(failure);
  });

  const skillsByUnrecordedKey = new Map<string, string[]>();
  for (const result of emitted) {
    for (const key of result.unrecordedKeys) {
      skillsByUnrecordedKey.set(key, [
        ...(skillsByUnrecordedKey.get(key) ?? []),
        result.skill.name,
      ]);
    }
  }
  const label = HOST_LABELS[host.id];
  const unrecorded = [...skillsByUnrecordedKey].map(([key, names]): Finding => ({
    severity: 'soft',
    code: 'skill-frontmatter-unrecorded',
    plugin,
    message: `frontmatter key "${key}" on ${label}: kept as written, because what ${label} does with a key it is not known to read is not established (stated by ${names.map((name) => `"${name}"`).join(', ')})`,
    hint: `check that ${label} loads a skill that states "${key}"`,
  }));

  return {
    changes: audience.changes,
    outcomes: [...audience.outcomes, ...emitted.flatMap((result) => result.outcomes)],
    findings: [
      ...audience.findings,
      ...emitted
        .flatMap((result) => result.findings)
        .filter((finding) => !reportedByAudience.has(finding)),
      ...unrecorded,
    ],
  };
}
