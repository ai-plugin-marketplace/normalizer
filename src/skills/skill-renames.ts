/**
 * Where each skill lands in a host's output, and the file changes that put it there.
 *
 * A skill kept under the `agent-only-` prefix is renamed, and so is its directory. Renames are
 * checked against each other and against everything else under `skills/`, so that none lands on
 * another entry or forms a cycle that no order of moves can apply. Rendering then turns every
 * draft into the host's changes, in an order that can be applied one change at a time. It is the
 * only place a host's files are rendered.
 *
 * Directory names are compared as a case-insensitive, normalisation-insensitive file system
 * compares them, so that the changes can be applied on any of them.
 *
 * @see ../../docs/specs/unified-model.md section 5.1
 */

import type { HostFileChange } from '../host-file-change.js';
import { CODEX_POLICY_FILE } from './codex-policy-file.js';
import type { HostSkillDraft } from './model.js';
import { renderSkillFile } from './skill-file.js';

/** The prefix a widened agent-only skill is emitted under, for its name and its directory. */
export const AGENT_ONLY_PREFIX = 'agent-only-';

/** The longest skill name a host accepts (spec section 5.1). */
const MAX_SKILL_NAME_LENGTH = 64;

/** Skill name grammar: lowercase letters and digits, in groups joined by single hyphens. */
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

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

/** Whether the draft is part of the host's output. */
function isEmitted(draft: HostSkillDraft): boolean {
  return draft.status === 'emitted';
}

/** Whether the skill has another name in the host's output than its own. */
function isRenamed(draft: HostSkillDraft): boolean {
  return draft.outputName !== draft.source.name;
}

/** One rule of the prefix fallback that a renamed skill breaks, as a finding would state it. */
export interface PrefixedNameFailure {
  readonly message: string;
  readonly hint: string;
}

/**
 * The build failures of the prefix fallback (spec section 5.1), by draft. A prefixed name must:
 *
 * - still be a valid skill name;
 * - fit in 64 characters;
 * - not be the name of another skill in the same host's output;
 * - not be the name of anything that stays under `skills/` on that host, since the skill's
 *   directory takes the prefixed name too. Names are compared as a case-insensitive file system
 *   compares them, so that the rename can be applied on any of them. An entry stays unless it is a
 *   skill this host leaves out or itself moves under the prefix; a directory without a readable
 *   skill, a file and a skill emitted in place all stay;
 * - not be one of a set of renames that land on each other's directories in a cycle, which no
 *   order of moves can apply.
 *
 * Only drafts that are emitted and renamed are checked. Each failing draft is listed with every
 * rule it breaks, in the order above.
 */
export function prefixedNameFailures(
  drafts: readonly HostSkillDraft[],
  skillsEntries: readonly string[],
  label: string,
): Map<HostSkillDraft, PrefixedNameFailure[]> {
  const emitted = drafts.filter(isEmitted);
  const prefixed = emitted.filter(isRenamed);
  const failures = new Map<HostSkillDraft, PrefixedNameFailure[]>();
  const fail = (draft: HostSkillDraft, message: string, hint: string): void => {
    failures.set(draft, [...(failures.get(draft) ?? []), { message, hint }]);
  };
  const leaveOutHint = `remove audience-fallback: widen to leave it out of ${label} instead`;
  const renameHint = `rename one of the two, or ${leaveOutHint}`;

  const draftByDirName = new Map(drafts.map((draft) => [baseName(draft.source.dir), draft]));
  /** An entry under `skills/` that this host removes or moves away before anything lands there. */
  const vacated = (entry: string): boolean => {
    const owner = draftByDirName.get(entry);
    return owner !== undefined && (!isEmitted(owner) || isRenamed(owner));
  };

  for (const draft of prefixed) {
    const { outputName } = draft;
    const ownDirName = baseName(draft.source.dir);
    if (!SKILL_NAME_RE.test(outputName)) {
      fail(
        draft,
        `the prefixed name "${outputName}" is not a valid skill name: names use lowercase letters, digits and single hyphens`,
        `rename the skill, or ${leaveOutHint}`,
      );
    }
    if (outputName.length > MAX_SKILL_NAME_LENGTH) {
      fail(
        draft,
        `the prefixed name "${outputName}" is ${String(outputName.length)} characters long, over the ${String(MAX_SKILL_NAME_LENGTH)}-character limit for a skill name`,
        `shorten the skill's name to ${String(MAX_SKILL_NAME_LENGTH - AGENT_ONLY_PREFIX.length)} characters or fewer, or ${leaveOutHint}`,
      );
    }
    for (const other of emitted) {
      if (other !== draft && other.outputName === outputName) {
        fail(
          draft,
          `the prefixed name "${outputName}" conflicts with skill "${other.source.name}" (${other.source.dir}), which has that name on ${label}`,
          renameHint,
        );
      }
    }
    if (ownDirName !== outputName && samePath(ownDirName, outputName)) {
      fail(
        draft,
        `the prefixed name "${outputName}" differs from the skill's directory "${ownDirName}" only in letter case or Unicode form, so the directory cannot be renamed to it on every file system`,
        `rename the directory to "${outputName}", or ${leaveOutHint}`,
      );
    }
    for (const entry of skillsEntries) {
      if (entry === ownDirName || !samePath(entry, outputName) || vacated(entry)) continue;
      const occupant = draftByDirName.get(entry);
      // A skill emitted in place under that very name is already reported above.
      if (occupant?.outputName === outputName) continue;
      fail(
        draft,
        occupant === undefined
          ? `the prefixed name "${outputName}" conflicts with skills/${entry}, which is already in the plugin`
          : `the prefixed name "${outputName}" conflicts with skill "${occupant.source.name}" (${occupant.source.dir}), whose directory has that name on ${label}`,
        renameHint,
      );
    }
  }

  // Renames that pass every rule above may still chain: one skill's new directory is another's
  // old one. Peel off renames whose target path is free; whatever is left forms a cycle.
  // A skill whose directory already has the prefixed name stays where it is.
  let pending = prefixed.filter(
    (draft) => !failures.has(draft) && baseName(draft.source.dir) !== draft.outputName,
  );
  for (;;) {
    const blockedPaths = new Set(pending.map((draft) => foldPath(baseName(draft.source.dir))));
    const free = pending.filter((draft) => !blockedPaths.has(foldPath(draft.outputName)));
    if (free.length === 0) break;
    pending = pending.filter((draft) => !free.includes(draft));
  }
  for (const draft of pending) {
    const occupant = pending.find((other) =>
      samePath(baseName(other.source.dir), draft.outputName),
    );
    fail(
      draft,
      `the prefixed name "${draft.outputName}" conflicts with skill "${occupant?.source.name ?? draft.outputName}" (${occupant?.source.dir ?? `skills/${draft.outputName}`}), and the two renames cannot both be applied`,
      renameHint,
    );
  }

  return failures;
}

/**
 * The changes that carry every draft into a host's output, in an order that can be applied one
 * change at a time: removals first, so that a left-out skill's path is free; then moves, each
 * directory moved away before another is moved onto its path; then writes, at the paths the moves
 * produced. Each file is written at most once, with everything every transform changed in it.
 *
 * @throws If the renames form a cycle, which {@link prefixedNameFailures} rejects beforehand.
 */
export function renderDrafts(drafts: readonly HostSkillDraft[]): HostFileChange[] {
  const removes: HostFileChange[] = [];
  const writes: HostFileChange[] = [];
  let pendingMoves: { readonly from: string; readonly to: string }[] = [];

  for (const draft of drafts) {
    const { source } = draft;
    if (!isEmitted(draft)) {
      removes.push({ kind: 'remove', path: source.dir });
      continue;
    }
    let dir = source.dir;
    if (isRenamed(draft) && baseName(source.dir) !== draft.outputName) {
      dir = `${parentDir(source.dir)}${draft.outputName}`;
      pendingMoves.push({ from: source.dir, to: dir });
    }
    if (draft.frontmatter !== undefined) {
      writes.push({
        kind: 'write',
        path: `${dir}/SKILL.md`,
        content: renderSkillFile(
          { ...source.file, frontmatter: draft.frontmatter },
          draft.frontmatterText,
        ),
      });
    }
    if (draft.policyFileContent !== undefined) {
      writes.push({
        kind: 'write',
        path: `${dir}/${CODEX_POLICY_FILE}`,
        content: draft.policyFileContent,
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
