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
 * which keys restrict a skill. A restriction must not be lost on a host without the author having
 * chosen that (unified model, section 3), and no such choice can be declared yet, so:
 *
 * - where a restricting key would have to be removed, or its relocation cannot be written, the
 *   skill is left out of the host and the build fails for it with a `hard` finding;
 * - where a host keeps a restricting key it does not read, the restriction does not apply there,
 *   and that is reported as a `soft` finding.
 *
 * The transform does not write files. It records its edits in the skill's per-host draft: the
 * host's frontmatter, the text of `agents/openai.yaml`, or that the skill is left out and why. The
 * audience transform runs on that draft next, and the drafts are rendered once, with both
 * transforms' edits. The `audience` and `audience-fallback` keys belong to the audience transform
 * and are not looked at here.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 4, 5.3 and 7
 * @see ../../docs/capability-grid.md
 * @see https://agentskills.io/specification (the floor: `name`, `description`, `license`,
 *   `compatibility`, `metadata`, `allowed-tools`)
 * @see https://code.claude.com/docs/en/skills.md#frontmatter-reference
 * @see https://learn.chatgpt.com/docs/build-skills.md#optional-metadata
 */

import { isAlias, isMap, isNode, isScalar, isSeq } from 'yaml';
import type { Document, Pair } from 'yaml';

import { frontmatterHandling } from '../capability-grid/lookup.js';
import type { HostId } from '../capability-grid/schema.js';
import type { Finding } from '../findings.js';
import type { FeatureOutcome } from '../outcome-report.js';
import { decideAudience, readsAuthoredRestrictions } from './audience-transform.js';
import { readClaudeCodeBoolean } from './claude-code-boolean.js';
import {
  CODEX_POLICY_FILE,
  codexPolicyFileContent,
  statedImplicitInvocation,
} from './codex-policy-file.js';
import { EMITTED_SKILL_SCOPE, HOST_LABELS, SOURCE_KEYS, withoutSourceKeys } from './model.js';
import type { HostSkillDraft, ProjectionContext } from './model.js';
import { removeFrontmatterPair, writeFrontmatter } from './skill-file.js';

/**
 * The feature identifier under which every frontmatter key's outcome is reported. The key is part
 * of the outcome's subject, `<skill>#<key>`, not of the feature: a key is author text and may hold
 * any character, while feature identifiers are a closed vocabulary.
 */
const SKILL_FRONTMATTER_FEATURE = 'skills.frontmatter';

/**
 * The frontmatter keys that restrict a skill, each with whether a given value does so. Losing one
 * of these on a host relaxes a restriction the author wrote (unified model, section 3).
 *
 * - `disallowed-tools`: tools taken away while the skill is active.
 * - `paths`: the files whose presence lets the skill load by itself.
 * - `disable-model-invocation`: keeps the agent from invoking the skill, unless it states false.
 * - `user-invocable`: keeps the user from invoking the skill, unless it states true.
 *
 * The first two restrict nothing when they hold no value or an empty list. The last two are
 * Claude Code boolean fields and are read as Claude Code reads them. Any value that does not state
 * the documented default counts, including one that is not a boolean at all: what the author meant
 * is then unknown, and the safe reading is that a restriction was meant.
 *
 * Each predicate takes the value's YAML node, with an alias already followed.
 *
 * `allowed-tools` is not one of them. It pre-approves tools, so without it a skill asks for
 * permission more often: taking it out is the safe direction, and only configures the skill.
 */
const RESTRICTING_KEYS: ReadonlyMap<string, (value: unknown) => boolean> = new Map<
  string,
  (value: unknown) => boolean
>([
  ['disallowed-tools', (value) => !statesNothing(value)],
  ['paths', (value) => !statesNothing(value)],
  ['disable-model-invocation', (value) => readClaudeCodeBoolean(value) !== false],
  ['user-invocable', (value) => readClaudeCodeBoolean(value) !== true],
]);

/** Whether a value node holds nothing: no value, an empty string or an empty list. */
function statesNothing(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (isScalar(value)) return value.value === null || value.value === '';
  return isSeq(value) && value.items.length === 0;
}

/**
 * The restricting keys that say who may invoke a skill, which is what a declared audience says in
 * host-neutral terms, each with the audience it restricts the skill to and whom it keeps out.
 */
const AUDIENCE_KEYS: ReadonlyMap<string, { restrictsTo: 'user' | 'agent'; keepsOut: string }> =
  new Map([
    ['disable-model-invocation', { restrictsTo: 'user', keepsOut: 'agent' }],
    ['user-invocable', { restrictsTo: 'agent', keepsOut: 'user' }],
  ]);

/**
 * How a relocated key is written on a host.
 *
 * - `codex-implicit-invocation-policy`: a Claude Code boolean key that, when it states true,
 *   becomes `policy.allow_implicit_invocation: false` in `agents/openai.yaml` beside the skill.
 *   When it states false it states Codex's default: Codex does not read the key, so it is left
 *   where it is and nothing is written.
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

/**
 * How a top-level key is named in lookups and reports. A key is normally a plain string. One that
 * is not is named as the author wrote it when it is a scalar (`1`, `~`, `true`) or an alias (`*k`),
 * and by its JSON form when it is a collection (`["a","b"]`). No grid entry lists such a key, so it
 * follows the host's rule for unlisted keys.
 */
function keyName(pair: Pair): string {
  const { key } = pair;
  if (isAlias(key)) return `*${key.source}`;
  if (isScalar(key)) return typeof key.value === 'string' ? key.value : (key.source ?? String(key));
  return JSON.stringify(isNode(key) ? key.toJSON() : key);
}

/**
 * The name each top-level entry is reported under, unique within the skill. Two different keys can
 * be written alike (a quoted `"1"` and a plain `1`); a later one is told apart by its position
 * among them, as in `1 (2)`, so that no two outcomes of a skill share a subject.
 */
function reportNames(pairs: readonly Pair[]): Map<Pair, string> {
  const seen = new Map<string, number>();
  const names = new Map<Pair, string>();
  for (const pair of pairs) {
    const name = keyName(pair);
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    names.set(pair, count === 1 ? name : `${name} (${String(count)})`);
  }
  return names;
}

/** A key's value node, following an alias. */
function valueNode(frontmatter: Document, pair: Pair): unknown {
  return isAlias(pair.value) ? pair.value.resolve(frontmatter) : pair.value;
}

/**
 * Carries one skill's frontmatter keys to one host, editing its draft. On a host the unified model
 * does not cover yet nothing records what the host does with a key, so the keys are left as
 * written.
 *
 * The draft's key report gets one outcome per key that was removed or relocated (a key that stays
 * has none), the findings about the keys, and the keys kept because the grid records neither the key
 * nor a rule for unlisted keys on the host.
 *
 * A `hard` finding means the build fails for the host, and the skill is left out of it, as the
 * audience transform does for its own failures: a restricting key the host's form cannot carry, a
 * relocation that cannot be written, and frontmatter that cannot be written back without the keys
 * taken out of it (another key refers to an anchor on one of them). The draft's status then holds
 * those findings, and its key report only the outcomes of the keys that caused it, `unavailable`
 * with the finding attached.
 *
 * Nothing the author wrote makes this function throw. A skill whose audience declaration cannot be
 * used is left out of every such host by the audience transform, and is not looked at here.
 *
 * @throws If the grid records a relocation for a key on a host that this package does not know how
 *   to write. The grid shipped with this package records none it cannot write.
 */
export function projectFrontmatter(draft: HostSkillDraft, context: ProjectionContext): void {
  if (context.host.kind !== 'grid') return;
  const { grid, plugin } = context;
  const host = context.host.id;
  const { source: skill } = draft;
  const { frontmatter } = skill.file;
  const { declaration } = skill;
  if (frontmatter === undefined || declaration === undefined || !isMap(frontmatter.contents)) {
    return;
  }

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
    feature: SKILL_FRONTMATTER_FEATURE,
    subject: `${skill.name}#${key}`,
    host,
  });
  const unavailable = (key: string, because: Finding): FeatureOutcome => ({
    ...outcomeBase(key),
    implementation: 'unavailable',
    fidelity: ['omitted'],
    findings: [because],
  });
  /** Leaves the skill out of the host, with the outcomes and `hard` findings that say why. */
  const leaveOut = (failures: readonly Finding[], failedKeys: readonly FeatureOutcome[]): void => {
    draft.status = { leftOut: failures };
    draft.keys = { outcomes: failedKeys, findings: [], unrecordedKeys: [] };
  };

  const copy = frontmatter.clone();
  let fileEdited = false;
  const policyFile = skill.codexPolicyFile;
  /** New text for `agents/openai.yaml`, once a relocation has written to it. */
  let policyFileContent: string | undefined;
  const outcomes: FeatureOutcome[] = [];
  const findings: Finding[] = [];
  const unrecordedKeys: string[] = [];
  const failures: Finding[] = [];
  const failedKeys: FeatureOutcome[] = [];
  const fail = (key: string, because: Finding): void => {
    failures.push(because);
    failedKeys.push(unavailable(key, because));
  };

  const pairs = isMap(copy.contents) ? [...copy.contents.items] : [];
  const names = reportNames(pairs);
  for (const pair of pairs) {
    const key = keyName(pair);
    // What the key is called in an outcome's subject; it differs from `key` only for a later one
    // of two keys that are written alike.
    const reported = names.get(pair) ?? key;
    const isPlainKey = isScalar(pair.key) && typeof pair.key.value === 'string';
    if (isPlainKey && (SOURCE_KEYS as readonly string[]).includes(key)) continue;
    const answer = frontmatterHandling(grid, host, key, EMITTED_SKILL_SCOPE);
    if (answer === undefined) {
      unrecordedKeys.push(key);
      continue;
    }
    const value = valueNode(copy, pair);
    const restricts = isPlainKey && RESTRICTING_KEYS.get(key)?.(value) === true;

    if (answer.handling === 'emit') {
      // A listed key is one the host reads. An unlisted one is kept in a file where the host
      // ignores it, which has the effect of removing it.
      if (!restricts || answer.basis !== 'unlisted') continue;
      // Where the skill declares who may invoke it, the host is built from that declaration. An
      // invocation key that restricts the skill to the declared audience says the same thing, and
      // the audience transform reports how it fared. One that restricts it to the other audience
      // contradicts the declaration, and on this host the declaration is what holds.
      const audienceKey = AUDIENCE_KEYS.get(key);
      if (audienceKey !== undefined && declaration.audience !== 'both') {
        if (audienceKey.restrictsTo !== declaration.audience) {
          findings.push(
            finding(
              'soft',
              'skill-audience-conflict',
              `the frontmatter key "${key}" keeps the ${audienceKey.keepsOut} from invoking the skill, but its declared audience is ${declaration.audience}; ${label} does not read the key, so the declared audience is what applies there and the ${audienceKey.keepsOut} is not kept out by it`,
              `remove "${key}", or change audience to match it`,
            ),
          );
        }
        continue;
      }
      findings.push(
        finding(
          'soft',
          'skill-frontmatter-unenforced',
          `the frontmatter key "${key}" restricts the skill, but ${label} does not read it, so the restriction does not apply there`,
          `confirm the skill may be used on ${label} without that restriction, or stop targeting ${label} with this plugin`,
        ),
      );
      continue;
    }

    if (answer.handling === 'remove') {
      if (restricts) {
        fail(
          reported,
          finding(
            'hard',
            'skill-frontmatter-removed',
            `the frontmatter key "${key}" restricts the skill, and ${label} does not accept it; taking it out would lift that restriction there, which the author has not chosen, so the skill is left out`,
            `remove "${key}" from the skill, or stop targeting ${label} with this plugin`,
          ),
        );
        continue;
      }
      const removed = finding(
        'soft',
        'skill-frontmatter-removed',
        `the frontmatter key "${key}" is removed, because ${label} does not accept it`,
        `confirm the skill works on ${label} without "${key}"`,
      );
      removeFrontmatterPair(copy, pair);
      fileEdited = true;
      findings.push(removed);
      outcomes.push(unavailable(reported, removed));
      continue;
    }

    const writer = isPlainKey ? RELOCATION_WRITERS[host].get(key) : undefined;
    if (writer === undefined) {
      throw new Error(
        `The capability grid records that the frontmatter key "${key}" is relocated on ${label}` +
          `${answer.target === undefined ? '' : ` (${answer.target})`}, ` +
          `but this package does not know how to write that.`,
      );
    }

    // The one writer there is: `codex-implicit-invocation-policy`.
    const policyPath = `${skill.dir}/${CODEX_POLICY_FILE}`;
    const stated = readClaudeCodeBoolean(value);
    if (stated === undefined) {
      findings.push(
        finding(
          'soft',
          'schema-invalid',
          `the frontmatter key "${key}" does not hold a boolean (true, false, yes, no, on, off, 1 or 0), so it is kept as written and not carried to ${policyPath}`,
          `write ${key}: true or ${key}: false`,
        ),
      );
      continue;
    }
    // False states the host's default. The host does not read the key, so it can stay.
    if (!stated) continue;

    if (policyFile.kind === 'unusable') {
      fail(
        reported,
        finding(
          'hard',
          'source-unreadable',
          `${policyPath} ${policyFile.problem}, so the frontmatter key "${key}" cannot be carried to it, and the skill is left out`,
          `fix ${policyPath}, or remove it to have one generated`,
        ),
      );
      continue;
    }
    const existing =
      policyFileContent ?? (policyFile.kind === 'file' ? policyFile.content : undefined);
    // A file the author wrote for this host says more about this host than a key written for
    // another. A declared user-only audience is the host-neutral intent and overrides the file,
    // which the audience transform does.
    if (
      existing !== undefined &&
      declaration.audience !== 'user' &&
      statedImplicitInvocation(existing) === true
    ) {
      findings.push(
        finding(
          'soft',
          'skill-audience-conflict',
          `the frontmatter key "${key}" keeps the agent from invoking the skill, but ${policyPath} states policy.allow_implicit_invocation: true; the file is the statement about ${label} and is kept as written, so the agent can invoke the skill there`,
          `remove policy.allow_implicit_invocation from ${policyPath} to have "${key}" apply on ${label}, or declare audience: user`,
        ),
      );
      continue;
    }
    const policy = codexPolicyFileContent(existing);
    if ('problem' in policy) {
      fail(
        reported,
        finding(
          'hard',
          // Content the host's format rejects, as opposed to a file that cannot be used at all.
          'schema-invalid',
          `${policyPath} ${policy.problem}, so the frontmatter key "${key}" cannot be carried to it, and the skill is left out`,
          `fix ${policyPath}, or remove it to have one generated`,
        ),
      );
      continue;
    }
    if (policy.content !== undefined) {
      policyFileContent = policy.content;
    }
    removeFrontmatterPair(copy, pair);
    fileEdited = true;
    outcomes.push({
      ...outcomeBase(reported),
      implementation: 'native',
      fidelity: [],
      findings: [],
    });
    if (declaration.audience === 'agent') {
      findings.push(
        finding(
          'soft',
          'skill-audience-conflict',
          `the frontmatter key "${key}" is carried to ${CODEX_POLICY_FILE} beside the skill as policy.allow_implicit_invocation: false, which keeps the agent from invoking the skill, but its declared audience is agent; only the user can then invoke it there`,
          `remove "${key}", or change audience to match it`,
        ),
      );
    }
  }

  if (failures.length > 0) {
    leaveOut(failures, failedKeys);
    return;
  }
  if (fileEdited) {
    // The audience transform takes its own keys out of the same frontmatter before it is written,
    // so what must be writable is the frontmatter without those as well. It is written here, and
    // the text is kept for rendering when the audience transform changes nothing more in it.
    //
    // A skill the host leaves out because of its declared audience has no frontmatter there: the
    // audience transform reports why it is left out and drops this transform's report. Whether the
    // edited frontmatter could be written then matters only to the check of hand-written
    // invocation keys, which reads the edited frontmatter where it is kept and the authored one
    // where it is not. Where that check reports nothing, the frontmatter is not written to find out.
    const audience = decideAudience(grid, host, declaration).kind;
    const leftOutForAudience = audience === 'omit' || audience === 'conditional-read';
    if (
      !leftOutForAudience ||
      readsAuthoredRestrictions(context.host, declaration, context.restrictingHostTargeted)
    ) {
      const written = writeFrontmatter(withoutSourceKeys(copy));
      if ('problem' in written) {
        leaveOut(
          [
            finding(
              'hard',
              'source-unreadable',
              `${skill.dir}/SKILL.md cannot be written without the frontmatter keys ${label} does not take in it (${written.problem}), so the skill is left out`,
              'do not refer to the value of one frontmatter key from another',
            ),
          ],
          [],
        );
        return;
      }
      draft.frontmatterText = written.text;
    }
    draft.frontmatter = copy;
    if (policyFileContent !== undefined) draft.policyFileContent = policyFileContent;
  }
  draft.keys = { outcomes, findings, unrecordedKeys };
}
