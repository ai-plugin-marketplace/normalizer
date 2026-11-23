/**
 * Host projection: the one entry point that carries a plugin's authored features to each host it
 * targets, and reports how each feature fared.
 *
 * A build calls {@link projectPluginForHosts} once per plugin. For every targeted host it returns
 * the file changes that turn the authored source into that host's form, one outcome per authored
 * feature, and the findings behind any loss. It reads the plugin's source and writes nothing, so a
 * build can apply the changes and a freshness check can compare against them from the same result.
 *
 * The features it projects today are the skill audience declarations (unified model, section 5.1).
 * Further features of the model (other skill features, hooks) are added behind this same call: they
 * contribute more changes, outcomes and findings to the same result, which is why the input and the
 * result are objects that can gain fields.
 *
 * What each host supports is read from the capability grid. The grid, and the individual transforms
 * this module composes, are internal to the package.
 *
 * @see ../docs/specs/unified-model.md sections 4, 4.1, 4.2, 5.1, 5.3 and 7
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import { loadCapabilityGrid } from './capability-grid/lookup.js';
import type { HostId } from './capability-grid/schema.js';
import type { Finding } from './findings.js';
import type { FeatureOutcome } from './outcome-report.js';
import { projectAudienceForHost } from './skills/audience-transform.js';
import type { HostFileChange } from './host-file-change.js';
import type { SourceSkill } from './skills/audience-transform.js';
import { parseSkillAudienceDeclaration } from './skills/audience.js';
import { frontmatterValues, parseSkillFile } from './skills/skill-file.js';

/**
 * A host a plugin can target, named as this package names its per-host modules.
 *
 * @beta
 */
export type HostTarget =
  'claude' | 'codex' | 'cursor' | 'gemini' | 'kiro' | 'open-plugins' | 'vercel';

/**
 * The capability grid's host for each target, or `undefined` for a target the grid does not
 * describe yet.
 *
 * The unified model's initial hosts are Claude Code, Codex, Claude.ai Chat and Claude.ai Cowork
 * (section 4.2). This package has no Claude.ai target, so the grid's two Claude.ai hosts are not
 * reachable from here. Cursor, Gemini CLI, Kiro, Open Plugins and Vercel Skills are re-expressed
 * against the model later: until then their output is the authored source without the source-only
 * keys, and no outcome is reported for them.
 */
const GRID_HOSTS: Readonly<Record<HostTarget, HostId | undefined>> = {
  claude: 'claude-code',
  codex: 'codex',
  cursor: undefined,
  gemini: undefined,
  kiro: undefined,
  'open-plugins': undefined,
  vercel: undefined,
};

/** Where a plugin keeps its skills, relative to its root: one directory per skill. */
const SKILLS_DIR = 'skills';

/** The file that defines a skill, inside the skill's directory. */
const SKILL_FILE = 'SKILL.md';

/** The Codex policy file an author may already keep beside a skill. */
const CODEX_POLICY_FILE = 'agents/openai.yaml';

/**
 * What to project: one plugin's authored source, and the hosts it targets.
 *
 * @beta
 */
export interface PluginProjectionInput {
  /** Absolute path of the plugin's authored source directory. */
  readonly pluginDir: string;
  /** The hosts the plugin targets. Each is reported once, in the order first given. */
  readonly targets: readonly HostTarget[];
  /** The plugin's name, used to scope findings. Defaults to the directory's name. */
  readonly plugin?: string;
}

/**
 * How a plugin's authored features reach one targeted host.
 *
 * @beta
 */
export interface HostProjection {
  /** The targeted host. */
  readonly target: HostTarget;
  /**
   * The changes that turn the authored source into this host's form, in the order to apply them;
   * each change applies to the result of the ones before it. An empty list means the authored
   * source is already this host's form. Paths are relative to the plugin's root and follow the
   * authored layout.
   */
  readonly changes: readonly HostFileChange[];
  /**
   * One outcome per authored feature and subject on this host: today, one per skill that states a
   * usable audience, including the default. Each outcome names the host as the unified model does
   * (`claude-code`, `codex`). Empty for a host the model does not cover yet (Cursor, Gemini CLI,
   * Kiro, Open Plugins, Vercel Skills); for those, `changes` only removes source-only keys.
   */
  readonly outcomes: readonly FeatureOutcome[];
  /**
   * Every finding about this host, including those attached to `outcomes`. A `hard` finding means
   * the build fails for this host and `changes` must not be applied; `soft` findings are warnings.
   */
  readonly findings: readonly Finding[];
}

/**
 * The result of projecting one plugin onto the hosts it targets.
 *
 * @beta
 */
export interface PluginProjection {
  /** One entry per targeted host, in the order the targets were first given. */
  readonly hosts: readonly HostProjection[];
  /**
   * Findings about the authored source itself, independent of any host: for example a skill whose
   * audience declaration states an unrecognised value. A `hard` finding here means the source
   * cannot be built for any host as written.
   */
  readonly findings: readonly Finding[];
}

/** Reads a file's text, or `undefined` when there is no file at the path. */
function readIfFile(absPath: string): string | undefined {
  return fs.statSync(absPath, { throwIfNoEntry: false })?.isFile() === true
    ? fs.readFileSync(absPath, 'utf-8')
    : undefined;
}

/**
 * Reads the plugin's skills and their audience declarations, in directory-name order. A skill whose
 * `SKILL.md` frontmatter cannot be read is reported and left untouched: nothing it states is known,
 * so no host form can be derived from it.
 */
function readSkills(
  pluginDir: string,
  plugin: string,
): { readonly skills: SourceSkill[]; readonly findings: Finding[] } {
  const skills: SourceSkill[] = [];
  const findings: Finding[] = [];
  const skillsRoot = path.join(pluginDir, SKILLS_DIR);
  if (fs.statSync(skillsRoot, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return { skills, findings };
  }

  const dirNames = fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  for (const dirName of dirNames) {
    const dir = `${SKILLS_DIR}/${dirName}`;
    const content = readIfFile(path.join(skillsRoot, dirName, SKILL_FILE));
    if (content === undefined) continue;

    const parsed = parseSkillFile(content);
    if (!parsed.ok) {
      findings.push({
        severity: 'hard',
        code: 'schema-invalid',
        plugin,
        message: `${dir}/${SKILL_FILE}: ${parsed.problem}`,
        hint: 'fix the frontmatter between the `---` lines so that it is a YAML mapping',
      });
      continue;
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
      codexPolicyFile: readIfFile(path.join(skillsRoot, dirName, ...CODEX_POLICY_FILE.split('/'))),
    });
  }
  return { skills, findings };
}

/**
 * Projects a plugin's authored features onto each host it targets.
 *
 * Reads the plugin's skills from `skills/<name>/SKILL.md` under `pluginDir` and returns, per
 * targeted host, the file changes that produce the host's form, the outcome of each feature, and
 * the findings. Nothing is written.
 *
 * For skill audience (unified model, section 5.1):
 *
 * - The `audience` and `audience-fallback` keys are removed from every host's output.
 * - Where the host has its own control for the declared audience, that control is emitted.
 * - Where it has none, the skill is left out of that host with a warning, or, for an agent-only
 *   skill declaring `audience-fallback: widen`, kept under the `agent-only-` prefix. The prefixed
 *   name must be a valid skill name of at most 64 characters that no other skill in that host's
 *   output has; otherwise the build fails for that host.
 * - A skill whose declaration cannot be used as written is reported in the result's own
 *   `findings` and is left out of every host the model covers.
 *
 * @throws If the capability grid enables the conditional-read projection on a host that cannot
 *   hide an agent-only skill. This package cannot build that projection yet, and the unified model
 *   does not yet say whether it or `audience-fallback: widen` applies. The grid shipped with this
 *   package enables it on no such host.
 *
 * @beta
 */
export function projectPluginForHosts(input: PluginProjectionInput): PluginProjection {
  const plugin = input.plugin ?? path.basename(input.pluginDir);
  const grid = loadCapabilityGrid();
  const { skills, findings } = readSkills(input.pluginDir, plugin);

  const hosts = [...new Set(input.targets)].map((target): HostProjection => {
    if (!Object.hasOwn(GRID_HOSTS, target)) {
      throw new Error(`Unknown host target: ${target}`);
    }
    const audience = projectAudienceForHost(grid, GRID_HOSTS[target], skills, plugin);
    return { target, ...audience };
  });

  return { hosts, findings };
}
