/**
 * Loading the capability grid and answering questions from it.
 *
 * Transforms ask questions such as "how does host H support skill feature F, and may it be used
 * by default?", "does host H grant power P at moment M?" and "does a failed call of tool T reach
 * the after-tool moment?". Each answer carries whether its evidence verifies it, decided only by
 * {@link isVerified}, so that no caller re-derives the evidence rule.
 *
 * Gaps are never silently filled with an optimistic answer:
 * - a statement that differs by installation scope cannot be read without naming the scope;
 * - a moment the grid has not recorded is reported as `undefined`, not as unavailable;
 * - an `unknown` safety fact is read as the unsafe answer (a failing hook does not block; an
 *   "ask" answer lets the action proceed; a failed call is not delivered).
 *
 * Internal to the package; not exported from the package root.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 5, 6, 7 and 8 (the evidence gate)
 * @see ../../docs/capability-grid.md
 */
import { HOST_DATA_JSON } from './data.generated.js';
import { GRID_SCHEMA_VERSION, gridSchema, HOST_IDS, hostFileSchema, isVerified } from './schema.js';
import type {
  DynamicContextMechanism,
  Evidence,
  FrontmatterHandling,
  Grid,
  HostEntry,
  HostId,
  MomentEntry,
  MomentId,
  PowerGrant,
  PowerId,
  ScopedSupport,
  SkillScope,
  Support,
  ToolEntry,
} from './schema.js';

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

/** Freeze a parsed grid throughout, so that no reader can change what another reads. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

let cached: Grid | undefined;

/**
 * The grid built from the data shipped with the package, validated once and frozen. The data is
 * embedded in a generated module rather than read from disk, so loading works wherever the
 * package's code runs, including after bundling.
 */
export function loadCapabilityGrid(): Grid {
  cached ??= deepFreeze(
    assembleGrid(
      Object.fromEntries(
        HOST_IDS.map((host) => [host, JSON.parse(HOST_DATA_JSON[host]) as unknown]),
      ) as Record<HostId, unknown>,
    ),
  );
  return cached;
}

/**
 * Select the statement that applies to a scope. A statement with overrides cannot be read without
 * a scope, because its general form may be more optimistic than every scope it covers.
 */
function forScope<T extends { readonly scopes?: Partial<Record<SkillScope, unknown>> | undefined }>(
  statement: T,
  scope: SkillScope | undefined,
  what: string,
): Omit<T, 'scopes'> | NonNullable<NonNullable<T['scopes']>[SkillScope]> {
  const { scopes, ...general } = statement;
  if (scopes === undefined || Object.keys(scopes).length === 0) {
    return general;
  }
  if (scope === undefined) {
    throw new Error(`${what} differs by scope; pass the skill's scope ('project' or 'plugin')`);
  }
  return scopes[scope] ?? general;
}

/** Skill audiences and other skill features recorded as one statement each. */
export type SkillFeature = 'userOnly' | 'agentOnly' | 'both' | 'conditionalRead';

/**
 * The grid's answer for one skill feature on one host.
 * - `verified`: the evidence includes a passing evaluation and no failing one.
 * - `enabledByDefault`: a native mapping is on by default even while unverified; a projection is
 *   on by default only once verified, and otherwise needs the author's opt-in; an unavailable
 *   feature never is; and neither is anything whose statement requires the author's choice
 *   (spec sections 3, 5.4 and 8).
 */
export interface SupportAnswer {
  readonly support: ScopedSupport;
  readonly verified: boolean;
  readonly enabledByDefault: boolean;
}

function answer(support: ScopedSupport): SupportAnswer {
  const verified = isVerified(support.evidence);
  const gatePasses =
    support.implementation === 'native' || (support.implementation === 'projection' && verified);
  return {
    support,
    verified,
    enabledByDefault: gatePasses && support.requiresAuthorChoice !== true,
  };
}

/**
 * How `host` supports a skill feature for a skill in `scope`. `scope` is required when the grid
 * records the feature differently per scope on that host.
 */
export function skillSupport(
  grid: Grid,
  host: HostId,
  feature: SkillFeature,
  scope?: SkillScope,
): SupportAnswer {
  const skills = grid.hosts[host].skills;
  const statement: Support =
    feature === 'conditionalRead' ? skills.conditionalRead : skills.audience[feature];
  return answer(forScope(statement, scope, `${feature} on ${host}`));
}

/**
 * How `host` supports one mechanism of dynamic context for a skill in `scope`, or `undefined`
 * when the grid does not record that mechanism for the host.
 */
export function dynamicContextSupport(
  grid: Grid,
  host: HostId,
  mechanism: DynamicContextMechanism,
  scope?: SkillScope,
): SupportAnswer | undefined {
  const statement = grid.hosts[host].skills.dynamicContext[mechanism];
  return statement === undefined
    ? undefined
    : answer(forScope(statement, scope, `dynamicContext.${mechanism} on ${host}`));
}

/** What a build does with one frontmatter key, and whether the grid lists the key itself. */
export interface FrontmatterAnswer {
  readonly handling: FrontmatterHandling['handling'];
  readonly target?: string | undefined;
  /** `listed` when the key has its own entry; `unlisted` when the host's default applies. */
  readonly basis: 'listed' | 'unlisted';
  readonly evidence: readonly Evidence[];
  readonly verified: boolean;
}

/**
 * What a build does with frontmatter `key` on `host` for a skill in `scope`: the key's own entry,
 * else the host's rule for unlisted keys, else `undefined` when the grid establishes neither.
 */
export function frontmatterHandling(
  grid: Grid,
  host: HostId,
  key: string,
  scope?: SkillScope,
): FrontmatterAnswer | undefined {
  const frontmatter = grid.hosts[host].skills.frontmatter;
  const listed = Object.hasOwn(frontmatter.keys, key) ? frontmatter.keys[key] : undefined;
  if (listed !== undefined) {
    const handling = forScope(listed, scope, `frontmatter key ${key} on ${host}`);
    return {
      handling: handling.handling,
      target: handling.target,
      basis: 'listed',
      evidence: handling.evidence,
      verified: isVerified(handling.evidence),
    };
  }
  const unlisted = frontmatter.unlisted;
  return unlisted === undefined
    ? undefined
    : {
        handling: unlisted.handling,
        basis: 'unlisted',
        evidence: unlisted.evidence,
        verified: isVerified(unlisted.evidence),
      };
}

/**
 * The grid's record of one moment on one host, or `undefined` when it is not recorded.
 * `enabledByDefault` applies the evidence gate to the moment's availability: a native event is
 * usable by default, a synthesized moment only once verified, an unavailable one never.
 */
export function momentSupport(
  grid: Grid,
  host: HostId,
  moment: MomentId,
): (MomentEntry & { readonly verified: boolean; readonly enabledByDefault: boolean }) | undefined {
  const entry = grid.hosts[host].hooks.moments[moment];
  if (entry === undefined) {
    return undefined;
  }
  const verified = isVerified(entry.evidence);
  const enabledByDefault =
    entry.implementation === 'native' || (entry.implementation === 'projection' && verified);
  return { ...entry, verified, enabledByDefault };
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
 * Whether the host, by default, blocks the action when the hook command exits with an error or
 * times out. `unknown` and a missing value both read as "does not block". A per-hook setting
 * that changes this is in `grant.failureBlockingSetting`.
 */
export function blocksOnHandlerFailureByDefault(grant: PowerGrant): boolean {
  return grant.blocksOnHandlerFailure === true;
}

/**
 * Whether answering "ask the user" lets the action proceed. Only an established `false` reads as
 * "does not proceed"; `unknown` and a missing value read as "proceeds" (spec section 6.4).
 */
export function askProceeds(grant: PowerGrant): boolean {
  return grant.askProceeds !== false;
}

/** The entry for `tool` in a list: an exact name beats a pattern; the first match wins. */
function findToolEntry(entries: readonly ToolEntry[], tool: string): ToolEntry | undefined {
  return (
    entries.find((entry) => entry.tool === tool) ??
    entries.find((entry) => entry.pattern !== undefined && new RegExp(entry.pattern).test(tool))
  );
}

/** Whether a failed call of one tool reaches the after-tool moment. */
export interface FailedCallAnswer {
  /** The recorded fact: `true`, `false` or `unknown`. */
  readonly coversFailedCalls: boolean | 'unknown';
  /** The fact as a transform must act on it: `unknown` reads as "not delivered". */
  readonly delivered: boolean;
  readonly evidence: readonly Evidence[];
  readonly verified: boolean;
}

/**
 * Whether a failed call of `tool`, in the host's own tool name, reaches the after-tool moment on
 * `host`. An excluded tool is never delivered. Otherwise the covered entry for the tool applies,
 * an exact name before a pattern. `undefined` when the grid does not record the tool there.
 */
export function failedCallCoverage(
  grid: Grid,
  host: HostId,
  tool: string,
): FailedCallAnswer | undefined {
  const entry = grid.hosts[host].hooks.moments['after-tool'];
  const scope = entry?.toolScope;
  if (entry === undefined || scope === undefined) {
    return undefined;
  }
  const inherited = scope.evidence ?? entry.evidence;
  const excluded = findToolEntry(scope.excluded, tool);
  if (excluded !== undefined) {
    const evidence = excluded.evidence ?? inherited;
    return { coversFailedCalls: false, delivered: false, evidence, verified: isVerified(evidence) };
  }
  const covered = findToolEntry(scope.covered, tool);
  if (covered?.coversFailedCalls === undefined) {
    return undefined;
  }
  const evidence = covered.evidence ?? inherited;
  return {
    coversFailedCalls: covered.coversFailedCalls,
    delivered: covered.coversFailedCalls === true,
    evidence,
    verified: isVerified(evidence),
  };
}
