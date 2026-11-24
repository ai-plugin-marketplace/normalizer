/**
 * The frontmatter transform: carries the frontmatter keys an author wrote in a `SKILL.md` to one
 * host.
 *
 * Hosts differ in the keys they read. Some reject a key they do not know, and some want what a key
 * says in a separate file. For every key of every skill, the transform asks the capability grid what
 * a build does with it on the host, and does that:
 *
 * - `emit`: the key stays where it is.
 * - `remove`: the key is taken out of the host's `SKILL.md`.
 * - `relocate`: the key is taken out, and what it says is written where the host reads it.
 *
 * A key the grid does not list follows the host's rule for unlisted keys. Where the grid records no
 * such rule, the key is kept and named in the result, so that the caller can warn about it.
 *
 * What a build does with a key is never decided here: it is read from the grid. What this module
 * does own is how each relocation is written, since the grid describes its target in prose only, and
 * which keys restrict a skill. Taking a restricting key out of a host's form lifts the restriction
 * there, which the unified model allows only when the author chose it; no such choice can be
 * declared yet, so it is reported as a `hard` finding.
 *
 * The transform does not write files. It returns the skill as it stands for the host after its
 * edits, in the same in-memory form it received; the audience transform runs on that and renders
 * each file once, with both transforms' edits. The `audience` and `audience-fallback` keys belong to
 * the audience transform and are not looked at here.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 4, 5.3 and 7
 * @see ../../docs/capability-grid.md
 * @see https://agentskills.io/specification (the floor: `name`, `description`, `license`,
 *   `compatibility`, `metadata`, `allowed-tools`)
 * @see https://code.claude.com/docs/en/skills.md#frontmatter-reference
 * @see https://learn.chatgpt.com/docs/build-skills.md#optional-metadata
 */

import { isMap, isScalar } from 'yaml';

import { frontmatterHandling } from '../capability-grid/lookup.js';
import type { Grid, HostId } from '../capability-grid/schema.js';
import type { Finding } from '../findings.js';
import type { FeatureOutcome } from '../outcome-report.js';
import {
  CODEX_POLICY_FILE,
  codexPolicyFileContent,
  EMITTED_SKILL_SCOPE,
  HOST_LABELS,
  SOURCE_KEYS,
} from './audience-transform.js';
import type { CodexPolicyFileSource, SourceSkill } from './audience-transform.js';
import { frontmatterValues, removeFrontmatterKey, renderSkillFile } from './skill-file.js';

/**
 * The prefix of the feature identifier under which a frontmatter key's outcome is reported; the key
 * follows it, as in `skills.frontmatter.model`.
 */
const SKILL_FRONTMATTER_FEATURE_PREFIX = 'skills.frontmatter.';

/**
 * The frontmatter keys that restrict a skill, each with whether a given value does so. Taking one
 * of these out of a host's form relaxes a restriction the author wrote (unified model, section 3).
 *
 * - `disallowed-tools`: tools taken away while the skill is active.
 * - `paths`: the files whose presence lets the skill load by itself.
 * - `disable-model-invocation`: keeps the agent from invoking the skill, unless it is `false`.
 * - `user-invocable`: keeps the user from invoking the skill, unless it is `true`.
 *
 * For the last two, any value other than the documented default counts, including one the host may
 * not accept (a quoted `"true"`): what the author meant is then unknown, and the safe reading is
 * that a restriction was meant.
 *
 * `allowed-tools` is not one of them. It pre-approves tools, so without it a skill asks for
 * permission more often: taking it out is the safe direction, and only configures the skill.
 */
const RESTRICTING_KEYS: ReadonlyMap<string, (value: unknown) => boolean> = new Map<
  string,
  (value: unknown) => boolean
>([
  ['disallowed-tools', () => true],
  ['paths', () => true],
  ['disable-model-invocation', (value) => value !== false],
  ['user-invocable', (value) => value !== true],
]);

/**
 * How a relocated key is written on a host.
 *
 * - `codex-implicit-invocation-policy`: a boolean key that, when `true`, becomes
 *   `policy.allow_implicit_invocation: false` in `agents/openai.yaml` beside the skill. When
 *   `false` it states Codex's default, and nothing is written.
 */
type RelocationWriter = 'codex-implicit-invocation-policy';

/**
 * The relocations this package can write, per host and key. This table says only how a relocation
 * is written; whether a key is relocated on a host is the grid's answer. A `relocate` answer with
 * no entry here means the grid and this table have drifted apart, which is reported as an error
 * rather than handled wrongly.
 */
const RELOCATION_WRITERS: Readonly<Record<HostId, ReadonlyMap<string, RelocationWriter>>> = {
  'claude-code': new Map(),
  codex: new Map([['disable-model-invocation', 'codex-implicit-invocation-policy']]),
  'claude-ai-chat': new Map(),
  'claude-ai-cowork': new Map(),
};

/** What the frontmatter transform produced for one skill on one host. */
export interface SkillFrontmatterResult {
  /**
   * The skill as it stands for the host: the given skill when nothing changed, otherwise a copy
   * whose `SKILL.md` and `agents/openai.yaml` hold the edits and are marked as edited.
   */
  readonly skill: SourceSkill;
  /** One outcome per key that was removed or relocated. A key that stays has none. */
  readonly outcomes: readonly FeatureOutcome[];
  /** Findings about this skill's keys on the host, including those attached to `outcomes`. */
  readonly findings: readonly Finding[];
  /**
   * The keys that were kept because the grid records neither the key nor a rule for unlisted keys
   * on the host. The caller reports each once per host.
   */
  readonly unrecordedKeys: readonly string[];
}

/** The top-level keys the author wrote, in order. Keys that are not plain strings are passed by. */
function authoredKeys(skill: SourceSkill): string[] {
  const contents = skill.file.frontmatter?.contents;
  if (!isMap(contents)) return [];
  return contents.items.flatMap((pair) =>
    isScalar(pair.key) && typeof pair.key.value === 'string' ? [pair.key.value] : [],
  );
}

/**
 * Carries one skill's frontmatter keys to one host the capability grid describes.
 *
 * A `hard` finding means the build fails for the host. The key it concerns is then handled as
 * follows: a restricting key that the host's form cannot carry is removed, as the grid says, with
 * the finding standing in for the author's missing choice; a key whose relocation cannot be written
 * stays where it is.
 *
 * Nothing the author wrote makes this function throw. Frontmatter that could not be written back
 * without the keys taken out of it (another key refers to an anchor on one of them) is left as it
 * is and reported.
 *
 * @throws If the grid records a relocation for a key on a host that this package does not know how
 *   to write. The grid shipped with this package records none.
 */
export function projectFrontmatterForHost(
  grid: Grid,
  host: HostId,
  skill: SourceSkill,
  plugin: string,
): SkillFrontmatterResult {
  const unchanged = (findings: readonly Finding[] = []): SkillFrontmatterResult => ({
    skill,
    outcomes: [],
    findings,
    unrecordedKeys: [],
  });
  const { frontmatter } = skill.file;
  if (frontmatter === undefined) return unchanged();

  const label = HOST_LABELS[host];
  const finding = (
    severity: Finding['severity'],
    code: Finding['code'],
    message: string,
    hint: string,
  ): Finding => ({
    severity,
    code,
    plugin,
    message: `skill "${skill.name}" on ${label}: ${message}`,
    hint,
  });
  const outcomeBase = (key: string) => ({
    feature: `${SKILL_FRONTMATTER_FEATURE_PREFIX}${key}`,
    subject: skill.name,
    host,
  });

  const values = frontmatterValues(skill.file);
  const copy = frontmatter.clone();
  let fileEdited = false;
  let policyFile: CodexPolicyFileSource = skill.codexPolicyFile;
  const outcomes: FeatureOutcome[] = [];
  const findings: Finding[] = [];
  const unrecordedKeys: string[] = [];

  for (const key of authoredKeys(skill)) {
    if ((SOURCE_KEYS as readonly string[]).includes(key)) continue;
    const answer = frontmatterHandling(grid, host, key, EMITTED_SKILL_SCOPE);
    if (answer === undefined) {
      unrecordedKeys.push(key);
      continue;
    }
    if (answer.handling === 'emit') continue;

    if (answer.handling === 'remove') {
      const restricts = RESTRICTING_KEYS.get(key)?.(values[key]) === true;
      const removed = restricts
        ? finding(
            'hard',
            'skill-frontmatter-removed',
            `the frontmatter key "${key}" restricts the skill, and ${label} does not accept it; taking it out lifts that restriction there, which the author has not chosen`,
            `remove "${key}" from the skill, or stop targeting ${label} with this plugin`,
          )
        : finding(
            'soft',
            'skill-frontmatter-removed',
            `the frontmatter key "${key}" is removed, because ${label} does not accept it`,
            `confirm the skill works on ${label} without "${key}"`,
          );
      removeFrontmatterKey(copy, key);
      fileEdited = true;
      findings.push(removed);
      outcomes.push({
        ...outcomeBase(key),
        implementation: 'unavailable',
        fidelity: ['omitted'],
        findings: [removed],
      });
      continue;
    }

    const writer = RELOCATION_WRITERS[host].get(key);
    if (writer === undefined) {
      throw new Error(
        `The capability grid records that the frontmatter key "${key}" is relocated on ${label}` +
          `${answer.target === undefined ? '' : ` (${answer.target})`}, ` +
          `but this package does not know how to write that.`,
      );
    }

    // The one writer there is: `codex-implicit-invocation-policy`.
    const value = values[key];
    const policyPath = `${skill.dir}/${CODEX_POLICY_FILE}`;
    if (typeof value !== 'boolean') {
      findings.push(
        finding(
          'soft',
          'schema-invalid',
          `the frontmatter key "${key}" is not \`true\` or \`false\`, so it is kept as written and not carried to ${policyPath}`,
          `write ${key}: true or ${key}: false`,
        ),
      );
      continue;
    }
    if (value) {
      const policy =
        policyFile.kind === 'unusable'
          ? { problem: policyFile.problem }
          : codexPolicyFileContent(policyFile.kind === 'file' ? policyFile.content : undefined);
      if ('problem' in policy) {
        findings.push(
          finding(
            'hard',
            // Content the host's format rejects, as opposed to a file that cannot be used at all.
            policyFile.kind === 'unusable' ? 'source-unreadable' : 'schema-invalid',
            `${policyPath} ${policy.problem}, so the frontmatter key "${key}" cannot be carried to it and is kept as written`,
            `fix ${policyPath}, or remove it to have one generated`,
          ),
        );
        continue;
      }
      if (policy.content !== undefined) {
        policyFile = { kind: 'file', content: policy.content, edited: true };
      }
    }
    removeFrontmatterKey(copy, key);
    fileEdited = true;
    outcomes.push({ ...outcomeBase(key), implementation: 'native', fidelity: [], findings: [] });
  }

  if (!fileEdited) return { skill, outcomes, findings, unrecordedKeys };

  // The audience transform takes its own keys out of the same frontmatter before it is written, so
  // what must be writable is the frontmatter without those as well.
  const file = { ...skill.file, frontmatter: copy };
  try {
    const written = copy.clone();
    for (const key of SOURCE_KEYS) removeFrontmatterKey(written, key);
    renderSkillFile({ ...file, frontmatter: written });
  } catch (error) {
    return unchanged([
      finding(
        'hard',
        'source-unreadable',
        `${skill.dir}/SKILL.md cannot be written without the frontmatter keys ${label} does not take in it (${error instanceof Error ? error.message : String(error)})`,
        'do not refer to the value of one frontmatter key from another',
      ),
    ]);
  }
  return {
    skill: { ...skill, file, fileEdited: true, codexPolicyFile: policyFile },
    outcomes,
    findings,
    unrecordedKeys,
  };
}
