/**
 * Reading a plugin's authored skills from disk for the transforms that project them.
 *
 * A skill is a directory directly under the plugin's `skills/` directory that holds a `SKILL.md`.
 * This reader finds those, parses each `SKILL.md`, and reads the audience each one declares.
 *
 * Its responsibility is that nothing an author stated goes unread without a finding. A transform
 * that never sees a skill cannot restrict it, so every way a skill can escape reading is reported
 * here: a file that cannot be read or parsed, a link that leaves the plugin, a `SKILL.md` in a place
 * this reader does not look. It also keeps the transforms inside the plugin: a file reached through
 * a link is not handed on as something to rewrite, because the rewrite would land on the link's
 * target.
 *
 * It reads the plugin only through a {@link PluginSource}, which keeps every read inside the plugin;
 * the rules here are about skills alone.
 *
 * Whether a skill's name matches its directory, and whether the frontmatter satisfies a host's
 * schema, are the host validators' concerns and are not checked here.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 5.1 and 5.3
 * @see https://agentskills.io/specification (skill directory layout)
 * @see https://learn.chatgpt.com/docs/build-skills.md (Codex follows symlinked skill folders)
 */

import * as path from 'node:path';

import { z } from 'zod';

import type { Finding } from '../findings.js';
import { isSameOrWithin, parseFrontmatterFile, parseJsonFile } from '../plugin-source.js';
import type { PluginEntry, PluginFile, PluginSource } from '../plugin-source.js';
import { parseSkillAudienceDeclaration } from './audience.js';
import { CODEX_POLICY_FILE } from './codex-policy-file.js';
import { withoutSourceKeys } from './model.js';
import type { CodexPolicyFileSource, SourceSkill } from './model.js';
import { frontmatterValues, writeFrontmatter } from './skill-file.js';

/** Where a plugin keeps its skills, relative to its root: one directory per skill. */
const SKILLS_DIR = 'skills';

/** The file that defines a skill, inside the skill's directory. */
const SKILL_FILE = 'SKILL.md';

/**
 * Host manifests whose `skills` field can name further skill directories, relative to the plugin's
 * root.
 */
const SKILL_NAMING_MANIFESTS = [
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  '.cursor-plugin/plugin.json',
] as const;

/** Directories that hold dependencies or repository data, never a plugin's own skills. */
const NOT_PLUGIN_CONTENT: ReadonlySet<string> = new Set(['node_modules', '.git']);

/**
 * The part of a host manifest this reader needs: its `skills` field. Anything else in it, and
 * whether it is valid for its host, is the validators' concern.
 */
const skillNamingManifestSchema = z.looseObject({ skills: z.unknown() });

/** A source key at the start of a line, for a `SKILL.md` whose frontmatter cannot be parsed. */
const SOURCE_KEY_LINE_RE = /^["']?audience(?:-fallback)?["']?[ \t]*:/m;

/** What the reader found under a plugin's `skills/` directory. */
export interface SourceSkills {
  /** The readable skills, in directory-name order. */
  readonly skills: readonly SourceSkill[];
  /**
   * The name of everything directly under `skills/`, readable skill or not, so that a transform
   * that renames a skill's directory knows which names are taken.
   */
  readonly entries: readonly string[];
  /** Findings about the source itself; a `hard` one means it cannot be built as written. */
  readonly findings: readonly Finding[];
}

/**
 * The skill's existing `agents/openai.yaml`. Anything other than a regular file inside the plugin,
 * reached without following a link at that path, is unusable: the file would have to be rewritten
 * or created there, and that must not land outside the plugin or on a directory.
 */
function readCodexPolicyFile(source: PluginSource, skillDir: string): CodexPolicyFileSource {
  const [parentName = ''] = CODEX_POLICY_FILE.split('/');
  const policyPath = `${skillDir}/${CODEX_POLICY_FILE}`;
  const outside = { kind: 'unusable', problem: 'does not resolve within the plugin' } as const;
  // A path that cannot be looked up, or that a link along it takes out of the plugin or nowhere,
  // cannot be shown to be inside the plugin.
  const policy = source.entry(policyPath);
  if (policy.kind === 'unusable') return outside;
  if (policy.kind === 'entry' && 'via' in policy.entry && policy.entry.via === 'link-outside') {
    return outside;
  }
  const parent = source.entry(`${skillDir}/${parentName}`);
  if (parent.kind === 'unusable') return outside;
  if (parent.kind === 'absent') return parent;
  if (parent.entry.kind === 'unreadable' || parent.entry.via === 'link-outside') return outside;
  if (parent.entry.kind !== 'directory' || parent.entry.via !== 'direct') {
    return {
      kind: 'unusable',
      problem: `cannot exist, because ${parentName} beside the skill is not a directory`,
    };
  }
  if (policy.kind === 'absent') return policy;
  if (policy.entry.kind !== 'file' || !('via' in policy.entry) || policy.entry.via !== 'direct') {
    return { kind: 'unusable', problem: 'is not a regular file' };
  }
  // Only a file shown to be inside the plugin is reported as one that could not be read.
  const read = source.read(policyPath);
  if (read.kind !== 'file') return read;
  return { kind: 'file', content: read.file.text };
}

/**
 * Every `SKILL.md` under the plugin, without following links, as paths relative to the plugin's
 * root, and the directories that could not be listed. Dependency and repository directories are
 * not plugin content and are not searched.
 */
function findSkillFiles(
  source: PluginSource,
  relDir = '',
  found: { files: string[]; unreadableDirs: string[] } = { files: [], unreadableDirs: [] },
): { readonly files: string[]; readonly unreadableDirs: string[] } {
  const listed = source.list(relDir);
  if (listed.kind !== 'directory') {
    found.unreadableDirs.push(relDir);
    return found;
  }
  for (const entry of listed.entries) {
    // An entry that cannot be looked at is searched as the listing names it, so that a directory
    // that cannot be searched is still reported.
    const kind =
      entry.kind === 'unreadable' ? entry.listed : entry.via === 'direct' ? entry.kind : 'link';
    const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
    if (kind === 'directory') {
      if (!NOT_PLUGIN_CONTENT.has(entry.name)) findSkillFiles(source, rel, found);
    } else if (kind === 'file' && entry.name === SKILL_FILE) {
      found.files.push(rel);
    }
  }
  return found;
}

/**
 * Whether a `SKILL.md` outside the supported layout states an audience. When its frontmatter
 * cannot be parsed, a line that looks like a source key counts, so that a broken file does not
 * hide a declaration.
 */
function statesAudience(file: PluginFile): boolean {
  const parsed = parseFrontmatterFile(file);
  if (!parsed.ok) return SOURCE_KEY_LINE_RE.test(file.text);
  const values = frontmatterValues(parsed.file);
  return Object.hasOwn(values, 'audience') || Object.hasOwn(values, 'audience-fallback');
}

/**
 * The directories a host manifest's `skills` field names, relative to the plugin's root. A host
 * loads a `SKILL.md` under one of these as a skill. Manifests that are missing, unreadable or
 * malformed name none; reporting those is the validators' concern. A manifest that resolves outside
 * the plugin through a link is not read, and counts as naming every directory.
 */
function manifestSkillDirs(source: PluginSource): string[] {
  const dirs: string[] = [];
  for (const manifest of SKILL_NAMING_MANIFESTS) {
    const read = source.read(manifest);
    if (read.kind === 'unusable' && read.reason === 'outside') {
      // A manifest reached through a link pointing outside the plugin is not read, yet a host that
      // follows the link loads whatever it names. Counting it as naming every directory (`''`)
      // keeps a skill a host might load from ever being under-reported. A link that dangles or
      // loops inside the plugin leads to no manifest, so it names none, like a missing one.
      dirs.push('');
      continue;
    }
    if (read.kind !== 'file') continue;
    const parsed = parseJsonFile(read.file, skillNamingManifestSchema);
    if (!parsed.ok) continue;
    const stated = parsed.value.skills;
    for (const value of Array.isArray(stated) ? stated : [stated]) {
      if (typeof value !== 'string' || path.isAbsolute(value)) continue;
      const segments = value.split(/[\\/]/).filter((segment) => segment !== '' && segment !== '.');
      if (!segments.includes('..')) dirs.push(segments.join('/'));
    }
  }
  return dirs;
}

/**
 * Whether a host loads a `SKILL.md` at `rel` as a skill although this reader does not project it:
 * at the plugin's root (Claude Code documents a single-skill plugin there), deeper under
 * `skills/`, or under a directory a host manifest's `skills` field names.
 */
function isLoadedBySomeHost(rel: string, manifestDirs: readonly string[]): boolean {
  return (
    rel === SKILL_FILE ||
    rel.startsWith(`${SKILLS_DIR}/`) ||
    manifestDirs.some((dir) => dir === '' || rel.startsWith(`${dir}/`))
  );
}

/**
 * Reads the plugin's skills and their audience declarations.
 *
 * Only `skills/<name>/SKILL.md` is read as a skill. A `SKILL.md` anywhere else under the plugin is
 * not projected. When such a file states an audience, the declaration would be neither enforced nor
 * removed: that is a `hard` finding where a host loads the file as a skill, and a `soft` one
 * elsewhere (a fixture, a template, an example), where no host could relax the restriction.
 *
 * A skill directory may be a link, as long as it resolves inside the plugin; it is then read like
 * any other. `SKILL.md` itself must be a regular file. A skill that cannot be read safely is
 * reported with a `hard` finding and is not handed to the transforms. Entries under `skills/` that
 * are not directories, including a link to a file, are not skills and are left to the packaging
 * validators.
 *
 * Two entries under `skills/` that resolve to the same directory, or one that resolves inside
 * another, are a `hard` finding and neither is projected: a change to one would also change, move
 * or orphan the other.
 *
 * Two skills that state the same name are a `hard` finding: their outcomes and findings could not
 * be told apart, and hosts load only one of them.
 *
 * Findings name the plugin as `source.name`.
 */
export function readSourceSkills(source: PluginSource): SourceSkills {
  const plugin = source.name;
  let skills: SourceSkill[] = [];
  const findings: Finding[] = [];
  const report = (
    code: 'source-unreadable' | 'schema-invalid',
    where: string,
    problem: string,
    hint: string,
    severity: Finding['severity'] = 'hard',
  ): void => {
    findings.push({ severity, code, plugin, message: `${where}: ${problem}`, hint });
  };
  /** Where every `SKILL.md` this reader has accounted for, read or reported, resolves. */
  const accountedFor = new Set<string>();
  const account = (rel: string): void => {
    // A path that does not resolve inside the plugin cannot be found again by the search below.
    const resolved = source.resolve(rel);
    if (resolved !== undefined) accountedFor.add(resolved);
  };

  let entries: readonly PluginEntry[] = [];
  const skillsRoot = source.list(SKILLS_DIR);
  if (skillsRoot.kind === 'directory') {
    entries = skillsRoot.entries;
  } else if (
    skillsRoot.kind === 'unusable' &&
    (skillsRoot.reason === 'outside' || skillsRoot.reason === 'unresolved')
  ) {
    report(
      'source-unreadable',
      SKILLS_DIR,
      'does not resolve within the plugin, so its skills are not read',
      'keep the skills directory inside the plugin',
    );
  } else if (skillsRoot.kind === 'unusable' && skillsRoot.reason === 'unreadable') {
    report('source-unreadable', SKILLS_DIR, skillsRoot.problem, 'check its permissions');
  }

  /** Every entry under `skills/` that is a directory inside the plugin, with where it resolves. */
  const directories: { readonly dir: string; readonly resolved: string }[] = [];

  for (const entry of entries) {
    const dirName = entry.name;
    const dir = `${SKILLS_DIR}/${dirName}`;
    const skillPath = `${dir}/${SKILL_FILE}`;

    if (entry.kind === 'unreadable') {
      report('source-unreadable', skillPath, entry.problem, 'check its permissions');
      continue;
    }
    if (entry.kind === 'missing') {
      report(
        'source-unreadable',
        dir,
        'is a dangling link: what it points to does not exist, so nothing can be read there',
        'remove the link, or restore what it points to',
      );
      continue;
    }
    // Anything but a directory, such as a link to a file, is not a skill; where it points is the
    // packaging validators' concern.
    if (entry.kind !== 'directory') continue;
    if (entry.via === 'link-outside') {
      report(
        'source-unreadable',
        dir,
        'is a link to a directory outside the plugin, so the skill is not read',
        'keep the skill inside the plugin, or link to a directory inside it',
      );
      continue;
    }
    // Every skill directory inside the plugin takes part in the overlap check below, whatever its
    // SKILL.md turns out to be.
    const resolved = source.resolve(dir);
    if (resolved === undefined) {
      report(
        'source-unreadable',
        skillPath,
        'could not be read (it no longer resolves within the plugin)',
        'check its permissions',
      );
      continue;
    }
    directories.push({ dir, resolved });

    const skillEntry = source.entry(skillPath);
    if (skillEntry.kind === 'absent') continue;
    if (skillEntry.kind === 'unusable') {
      report('source-unreadable', skillPath, skillEntry.problem, 'check its permissions');
      continue;
    }
    const found = skillEntry.entry;
    if (found.kind === 'directory' && found.via === 'direct') continue;
    account(skillPath);
    if (found.kind !== 'file' || found.via !== 'direct') {
      report(
        'source-unreadable',
        skillPath,
        'is not a regular file, so the skill is not read',
        `make ${skillPath} a regular file rather than a link`,
      );
      continue;
    }
    const read = source.read(skillPath);
    if (read.kind === 'absent') continue;
    if (read.kind === 'unusable') {
      report('source-unreadable', skillPath, read.problem, 'check its permissions');
      continue;
    }

    const parsed = parseFrontmatterFile(read.file);
    if (!parsed.ok) {
      report(
        'schema-invalid',
        skillPath,
        parsed.problem,
        'put the frontmatter between two `---` lines, starting on the first line, as a YAML mapping',
      );
      continue;
    }
    // The frontmatter every host's SKILL.md starts from must be writable. Only the YAML writer
    // itself tells exactly what it can write, and a skill it cannot write is reported here, once,
    // before any host is projected; so it is written here, and the text is kept for the hosts that
    // write it unchanged.
    let hostFrontmatterText: string | undefined;
    if (parsed.file.frontmatter !== undefined) {
      const written = writeFrontmatter(withoutSourceKeys(parsed.file.frontmatter));
      if ('problem' in written) {
        report(
          'source-unreadable',
          skillPath,
          `the frontmatter cannot be written without its audience keys (${written.problem})`,
          'do not refer to the audience or audience-fallback value from another key',
        );
        continue;
      }
      hostFrontmatterText = written.text;
    }

    const values = frontmatterValues(parsed.file);
    const statedName = values['name'];
    const name = typeof statedName === 'string' && statedName !== '' ? statedName : dirName;
    const audience = parseSkillAudienceDeclaration(values, { skill: name, plugin });
    findings.push(...audience.findings);
    skills.push({
      dir,
      name,
      file: parsed.file,
      declaration: audience.declaration,
      codexPolicyFile: readCodexPolicyFile(source, dir),
      ...(hostFrontmatterText === undefined ? {} : { hostFrontmatterText }),
    });
  }

  // Entries that are one directory on disk, or nested in one another, cannot be projected
  // independently.
  const entangled = new Set<string>();
  const skillDirs = new Set(skills.map((skill) => skill.dir));
  for (const [index, first] of directories.entries()) {
    for (const second of directories.slice(index + 1)) {
      if (!skillDirs.has(first.dir) && !skillDirs.has(second.dir)) continue;
      const same = first.resolved === second.resolved;
      const nested =
        isSameOrWithin(first.resolved, second.resolved) ||
        isSameOrWithin(second.resolved, first.resolved);
      if (!nested) continue;
      const [inner, outer] = isSameOrWithin(first.resolved, second.resolved)
        ? [first, second]
        : [second, first];
      entangled.add(first.dir).add(second.dir);
      report(
        'source-unreadable',
        `${first.dir} and ${second.dir}`,
        same
          ? 'resolve to the same directory, so they cannot be built as two skills; neither is read'
          : `${inner.dir} resolves to a directory inside ${outer.dir}, so the two cannot be built independently; neither is read`,
        'give each skill its own directory, and link to it from at most one place under skills/',
      );
    }
  }
  skills = skills.filter((skill) => !entangled.has(skill.dir));

  const dirsByName = new Map<string, string[]>();
  for (const skill of skills) {
    dirsByName.set(skill.name, [...(dirsByName.get(skill.name) ?? []), skill.dir]);
  }
  for (const [name, dirs] of dirsByName) {
    if (dirs.length < 2) continue;
    findings.push({
      severity: 'hard',
      code: 'skill-name-duplicate',
      plugin,
      message: `skill name "${name}" is stated by ${String(dirs.length)} skills: ${dirs.join(', ')}`,
      hint: 'give each skill its own name',
    });
  }

  const manifestDirs = manifestSkillDirs(source);
  const search = findSkillFiles(source);
  for (const dir of search.unreadableDirs) {
    report(
      'source-unreadable',
      dir,
      `could not be searched, so a ${SKILL_FILE} under it that states an audience would go unnoticed`,
      'check its permissions',
      'soft',
    );
  }
  for (const rel of search.files) {
    const resolved = source.resolve(rel);
    if (resolved === undefined || accountedFor.has(resolved)) continue;
    const read = source.read(rel);
    if (read.kind !== 'file' || !statesAudience(read.file)) continue;
    findings.push({
      severity: isLoadedBySomeHost(rel, manifestDirs) ? 'hard' : 'soft',
      code: 'skill-location-unsupported',
      plugin,
      message: `${rel} states an audience, but only ${SKILLS_DIR}/<name>/${SKILL_FILE} is read: the audience would not be enforced, and its keys would stay in every host's output`,
      hint: `move the skill to ${SKILLS_DIR}/<name>/${SKILL_FILE}, or remove its audience and audience-fallback keys`,
    });
  }

  return { skills, entries: entries.map((entry) => entry.name), findings };
}
