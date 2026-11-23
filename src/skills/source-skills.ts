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
 * Whether a skill's name matches its directory, and whether the frontmatter satisfies a host's
 * schema, are the host validators' concerns and are not checked here.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 5.1 and 5.3
 * @see https://agentskills.io/specification (skill directory layout)
 * @see https://learn.chatgpt.com/docs/build-skills.md (Codex follows symlinked skill folders)
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import type { Finding } from '../findings.js';
import { isContainedPackagePath } from '../targets/open-plugins/mcp.js';
import {
  authoredRestrictionConflicts,
  CODEX_POLICY_FILE,
  renderHostSkillFile,
} from './audience-transform.js';
import type { CodexPolicyFileSource, SourceSkill } from './audience-transform.js';
import { parseSkillAudienceDeclaration } from './audience.js';
import { frontmatterValues, parseSkillFile } from './skill-file.js';

/** Where a plugin keeps its skills, relative to its root: one directory per skill. */
const SKILLS_DIR = 'skills';

/** The file that defines a skill, inside the skill's directory. */
const SKILL_FILE = 'SKILL.md';

/** Directories that hold dependencies or repository data, never a plugin's own skills. */
const NOT_PLUGIN_CONTENT: ReadonlySet<string> = new Set(['node_modules', '.git']);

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

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The skill's existing `agents/openai.yaml`. Anything other than a regular file inside the plugin,
 * reached without following a link at that path, is unusable: the file would have to be rewritten
 * or created there, and that must not land outside the plugin or on a directory.
 */
function readCodexPolicyFile(pluginDir: string, skillDir: string): CodexPolicyFileSource {
  const segments = CODEX_POLICY_FILE.split('/');
  const full = path.join(pluginDir, ...skillDir.split('/'), ...segments);
  try {
    if (!isContainedPackagePath(pluginDir, full)) {
      return { kind: 'unusable', problem: 'does not resolve within the plugin' };
    }
    const parent = fs.lstatSync(path.dirname(full), { throwIfNoEntry: false });
    if (parent === undefined) return { kind: 'absent' };
    if (!parent.isDirectory()) {
      return {
        kind: 'unusable',
        problem: `cannot exist, because ${segments[0] ?? ''} beside the skill is not a directory`,
      };
    }
    const stat = fs.lstatSync(full, { throwIfNoEntry: false });
    if (stat === undefined) return { kind: 'absent' };
    if (!stat.isFile()) return { kind: 'unusable', problem: 'is not a regular file' };
    return { kind: 'file', content: fs.readFileSync(full, 'utf-8') };
  } catch (error) {
    return { kind: 'unusable', problem: `could not be read (${describeError(error)})` };
  }
}

/**
 * Every `SKILL.md` under the plugin, without following links, as paths relative to the plugin's
 * root. Dependency and repository directories are not plugin content and are not searched.
 */
function findSkillFiles(pluginDir: string, relDir = ''): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(path.join(pluginDir, relDir), { withFileTypes: true });
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const entry of entries) {
    const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!NOT_PLUGIN_CONTENT.has(entry.name)) found.push(...findSkillFiles(pluginDir, rel));
    } else if (entry.isFile() && entry.name === SKILL_FILE) {
      found.push(rel);
    }
  }
  return found;
}

/**
 * Whether a `SKILL.md` outside the supported layout states an audience. When its frontmatter
 * cannot be parsed, a line that looks like a source key counts, so that a broken file does not
 * hide a declaration.
 */
function statesAudience(content: string): boolean {
  const parsed = parseSkillFile(content);
  if (!parsed.ok) return SOURCE_KEY_LINE_RE.test(content);
  const values = frontmatterValues(parsed.file);
  return Object.hasOwn(values, 'audience') || Object.hasOwn(values, 'audience-fallback');
}

/**
 * Reads the plugin's skills and their audience declarations.
 *
 * Only `skills/<name>/SKILL.md` is read as a skill. A `SKILL.md` anywhere else under the plugin
 * (nested deeper, at the plugin's root, or in a directory a host manifest names) is not projected;
 * when such a file states an audience, that is a `hard` finding, because the declaration would be
 * neither enforced nor removed.
 *
 * A skill directory may be a link, as long as it resolves inside the plugin; it is then read like
 * any other. `SKILL.md` itself must be a regular file. A skill that cannot be read safely is
 * reported with a `hard` finding and is not handed to the transforms.
 *
 * Two skills that state the same name are a `hard` finding: their outcomes and findings could not
 * be told apart, and hosts load only one of them.
 *
 * @throws If `pluginDir` is not an existing directory. That is a caller error, not a property of
 *   the plugin's content.
 */
export function readSourceSkills(pluginDir: string, plugin: string): SourceSkills {
  if (fs.statSync(pluginDir, { throwIfNoEntry: false })?.isDirectory() !== true) {
    throw new Error(`Plugin directory does not exist or is not a directory: ${pluginDir}`);
  }

  const skills: SourceSkill[] = [];
  const findings: Finding[] = [];
  const unreadable = (where: string, problem: string, hint: string): void => {
    findings.push({
      severity: 'hard',
      code: 'schema-invalid',
      plugin,
      message: `${where}: ${problem}`,
      hint,
    });
  };
  /** Resolved paths of every `SKILL.md` this reader has accounted for, read or reported. */
  const accountedFor = new Set<string>();
  const account = (full: string): void => {
    try {
      accountedFor.add(fs.realpathSync(full));
    } catch {
      // A path that does not resolve cannot be found again by the search below.
    }
  };

  const skillsRoot = path.join(pluginDir, SKILLS_DIR);
  let entries: string[] = [];
  if (fs.lstatSync(skillsRoot, { throwIfNoEntry: false }) !== undefined) {
    if (!isContainedPackagePath(pluginDir, skillsRoot)) {
      unreadable(
        SKILLS_DIR,
        'does not resolve within the plugin, so its skills are not read',
        'keep the skills directory inside the plugin',
      );
    } else if (fs.statSync(skillsRoot, { throwIfNoEntry: false })?.isDirectory() === true) {
      try {
        entries = fs.readdirSync(skillsRoot).sort();
      } catch (error) {
        unreadable(
          SKILLS_DIR,
          `could not be read (${describeError(error)})`,
          'check its permissions',
        );
      }
    }
  }

  for (const dirName of entries) {
    const dir = `${SKILLS_DIR}/${dirName}`;
    const fullDir = path.join(skillsRoot, dirName);
    const skillPath = `${dir}/${SKILL_FILE}`;
    const fullSkillPath = path.join(fullDir, SKILL_FILE);

    if (!isContainedPackagePath(pluginDir, fullDir)) {
      unreadable(
        dir,
        'is a link that does not resolve within the plugin, so the skill is not read',
        'keep the skill inside the plugin, or link to a directory inside it',
      );
      continue;
    }

    let content: string;
    try {
      if (!fs.statSync(fullDir).isDirectory()) continue;
      const stat = fs.lstatSync(fullSkillPath, { throwIfNoEntry: false });
      if (stat === undefined || stat.isDirectory()) continue;
      account(fullSkillPath);
      if (!stat.isFile()) {
        unreadable(
          skillPath,
          'is not a regular file, so the skill is not read',
          `make ${skillPath} a regular file rather than a link`,
        );
        continue;
      }
      content = fs.readFileSync(fullSkillPath, 'utf-8');
    } catch (error) {
      unreadable(skillPath, `could not be read (${describeError(error)})`, 'check its permissions');
      continue;
    }

    const parsed = parseSkillFile(content);
    if (!parsed.ok) {
      unreadable(
        skillPath,
        parsed.problem,
        'put the frontmatter between two `---` lines, starting on the first line, as a YAML mapping',
      );
      continue;
    }
    try {
      renderHostSkillFile({ file: parsed.file });
    } catch (error) {
      unreadable(
        skillPath,
        `the frontmatter cannot be written without its audience keys (${describeError(error)})`,
        'do not refer to the audience or audience-fallback value from another key',
      );
      continue;
    }

    const values = frontmatterValues(parsed.file);
    const statedName = values['name'];
    const name = typeof statedName === 'string' && statedName !== '' ? statedName : dirName;
    const audience = parseSkillAudienceDeclaration(values, { skill: name, plugin });
    const skill: SourceSkill = {
      dir,
      name,
      file: parsed.file,
      declaration: audience.declaration,
      codexPolicyFile: readCodexPolicyFile(pluginDir, dir),
    };
    findings.push(...audience.findings, ...authoredRestrictionConflicts(skill, values, plugin));
    skills.push(skill);
  }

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

  for (const rel of findSkillFiles(pluginDir)) {
    const full = path.join(pluginDir, ...rel.split('/'));
    let content: string;
    try {
      if (accountedFor.has(fs.realpathSync(full))) continue;
      content = fs.readFileSync(full, 'utf-8');
    } catch {
      continue;
    }
    if (!statesAudience(content)) continue;
    findings.push({
      severity: 'hard',
      code: 'skill-location-unsupported',
      plugin,
      message: `${rel} states an audience, but only ${SKILLS_DIR}/<name>/${SKILL_FILE} is read: the audience would not be enforced, and its keys would stay in every host's output`,
      hint: `move the skill to ${SKILLS_DIR}/<name>/${SKILL_FILE}, or remove its audience and audience-fallback keys`,
    });
  }

  return { skills, entries, findings };
}
