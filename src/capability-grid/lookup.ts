/**
 * Loading the capability grid and answering questions from it.
 *
 * Transforms ask two kinds of question: "how does host H support skill feature F, and may it be
 * used by default?" and "does host H grant power P at moment M?". Each answer carries whether its
 * evidence verifies it, decided only by {@link isVerified}, so that no caller re-derives the
 * evidence rule.
 *
 * A missing moment is reported as `undefined`, not as unavailable: the grid has not recorded it,
 * which is a gap in knowledge rather than a statement about the host.
 *
 * Internal to the package; not exported from the package root.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 7 and 8 (the evidence gate)
 * @see ../../docs/capability-grid.md
 */
import { readFileSync } from 'node:fs';
import { GRID_SCHEMA_VERSION, gridSchema, HOST_IDS, hostFileSchema, isVerified } from './schema.js';
import type {
  Evidence,
  Grid,
  HostEntry,
  HostId,
  MomentEntry,
  MomentId,
  PowerGrant,
  PowerId,
  SkillScope,
  Support,
} from './schema.js';

/**
 * Read one host's data file as untyped JSON. The files are read at run time rather than imported,
 * so their contents reach the program only through {@link hostFileSchema}: the schema, not
 * TypeScript's inference of the JSON, is what gives the data its type. The build copies the files
 * next to the compiled module.
 */
export function readHostFile(host: HostId): unknown {
  return JSON.parse(readFileSync(new URL(`./data/${host}.json`, import.meta.url), 'utf8'));
}

/**
 * Validate per-host data files and assemble them into a grid. Each file must parse, and must
 * describe the host it is filed under, so a copied file cannot silently stand in for another host.
 */
export function assembleGrid(files: Readonly<Record<HostId, unknown>>): Grid {
  const hosts: Partial<Record<HostId, HostEntry>> = {};
  for (const [key, raw] of Object.entries(files) as [HostId, unknown][]) {
    const { schemaVersion: _version, host, ...entry } = hostFileSchema.parse(raw);
    if (host !== key) {
      throw new Error(`capability grid file for ${key} describes ${host}`);
    }
    hosts[key] = entry;
  }
  return gridSchema.parse({ schemaVersion: GRID_SCHEMA_VERSION, hosts });
}

let cached: Grid | undefined;

/** The grid built from the data files shipped with the package, validated once. */
export function loadCapabilityGrid(): Grid {
  cached ??= assembleGrid(
    Object.fromEntries(HOST_IDS.map((host) => [host, readHostFile(host)])) as Record<
      HostId,
      unknown
    >,
  );
  return cached;
}

/** Skill features that the grid records as implementation plus fidelity. */
export type SkillFeature = 'userOnly' | 'agentOnly' | 'both' | 'conditionalRead' | 'dynamicContext';

/**
 * The grid's answer for one skill feature on one host.
 * - `verified`: the evidence includes a passing evaluation and no failing one.
 * - `enabledByDefault`: a native mapping is on by default even while unverified; a projection is
 *   on by default only once verified, and otherwise needs the author's opt-in; an unavailable
 *   feature never is (spec sections 3 and 8).
 */
export interface SupportAnswer {
  readonly support: Support;
  readonly verified: boolean;
  readonly enabledByDefault: boolean;
}

function answer(support: Support): SupportAnswer {
  const verified = isVerified(support.evidence);
  const enabledByDefault =
    support.implementation === 'native' || (support.implementation === 'projection' && verified);
  return { support, verified, enabledByDefault };
}

/**
 * How `host` supports a skill feature. For an audience, a `scope` selects that scope's override
 * when the grid records one, and otherwise the general statement.
 */
export function skillSupport(
  grid: Grid,
  host: HostId,
  feature: SkillFeature,
  scope?: SkillScope,
): SupportAnswer {
  const skills = grid.hosts[host].skills;
  switch (feature) {
    case 'conditionalRead':
    case 'dynamicContext':
      return answer(skills[feature]);
    case 'userOnly':
    case 'agentOnly':
    case 'both': {
      const { scopes, ...general } = skills.audience[feature];
      const override = scope === undefined ? undefined : scopes?.[scope];
      return answer(override ?? general);
    }
  }
}

/** The grid's record of one moment on one host, or `undefined` when it is not recorded. */
export function momentSupport(
  grid: Grid,
  host: HostId,
  moment: MomentId,
): (MomentEntry & { readonly verified: boolean }) | undefined {
  const entry = grid.hosts[host].hooks.moments[moment];
  return entry === undefined ? undefined : { ...entry, verified: isVerified(entry.evidence) };
}

/**
 * Whether `host` grants `power` at `moment`, with the evidence that applies: the power's own when
 * it cites any, otherwise the moment's. `undefined` when the moment is not recorded.
 */
export function powerSupport(
  grid: Grid,
  host: HostId,
  moment: MomentId,
  power: PowerId,
):
  | (PowerGrant & { readonly evidence: readonly Evidence[]; readonly verified: boolean })
  | undefined {
  const entry = grid.hosts[host].hooks.moments[moment];
  if (entry === undefined) {
    return undefined;
  }
  const grant = entry.powers[power];
  const evidence = grant.evidence ?? entry.evidence;
  return { ...grant, evidence, verified: isVerified(evidence) };
}

/**
 * Whether a failed call of `tool` reaches the after-tool moment on `host`: the tool's own entry,
 * else the `*` entry for every covered tool, else `undefined` when the grid does not record it.
 * `tool` is the host's own tool name as the grid spells it.
 */
export function failedCallCoverage(
  grid: Grid,
  host: HostId,
  tool: string,
): { readonly covered: boolean; readonly verified: boolean } | undefined {
  const entry = grid.hosts[host].hooks.moments['after-tool'];
  const scope = entry?.toolScope;
  const coverage = scope?.coversFailedCalls;
  if (entry === undefined || scope === undefined || coverage === undefined) {
    return undefined;
  }
  const covered = coverage[tool] ?? coverage['*'];
  if (covered === undefined) {
    return undefined;
  }
  return { covered, verified: isVerified(scope.evidence ?? entry.evidence) };
}
