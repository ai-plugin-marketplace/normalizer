/**
 * Loading the capability grid and answering questions from it.
 *
 * Transforms ask questions such as "how does host H support skill feature F, and may it be used
 * by default?", "does host H grant power P at moment M?", "is tool T covered at moment M?" and
 * "does a failed call of tool T reach the after-tool moment?". Each answer carries whether its evidence verifies it, decided only by
 * {@link isVerified}, so that no caller re-derives the evidence rule.
 *
 * Gaps are never silently filled with an optimistic answer:
 * - a statement that differs by installation scope cannot be read without naming the scope;
 * - a moment the grid has not recorded is reported as `undefined`, not as unavailable;
 * - a tool no tool-scope entry names or matches is reported as `undefined`, not as covered;
 * - an `unknown` safety fact is read as the unsafe answer (a failing hook does not block; an
 *   "ask" answer lets the action proceed; a failed call is not delivered).
 *
 * Internal to the package; not exported from the package root.
 *
 * @see ../../docs/specs/unified-model.md sections 3, 5, 6, 7 and 8 (the evidence gate)
 * @see ../../docs/capability-grid.md
 */
import { HOST_DATA_JSON, TARGETS_DATA_JSON } from './data.generated.js';
import {
  failedEvaluations,
  GRID_SCHEMA_VERSION,
  gridSchema,
  HOST_IDS,
  hostFileSchema,
  isVerified,
  targetsFileSchema,
} from './schema.js';
import type {
  DynamicContextMechanism,
  EvaluationEvidence,
  Evidence,
  FrontmatterHandling,
  Grid,
  HostEntry,
  HostId,
  McpFeature,
  MomentEntry,
  MomentId,
  NonHostTargetId,
  PowerGrant,
  PowerId,
  ScopedSupport,
  SkillScope,
  Support,
  TargetGap,
  TargetGapFeature,
  ToolEntry,
} from './schema.js';

/**
 * Validate per-host data files and the targets file, and assemble them into a grid. Each file must
 * parse, and each host file must describe the host it is filed under, so a copied file cannot
 * silently stand in for another host.
 */
export function assembleGrid(files: Readonly<Record<HostId, unknown>>, targetsFile: unknown): Grid {
  const hosts: Partial<Record<HostId, HostEntry>> = {};
  for (const [key, raw] of Object.entries(files) as [HostId, unknown][]) {
    const { schemaVersion: _version, host, ...entry } = hostFileSchema.parse(raw);
    if (host !== key) {
      throw new Error(`capability grid file for ${key} describes ${host}`);
    }
    hosts[key] = entry;
  }
  const { targets } = targetsFileSchema.parse(targetsFile);
  return gridSchema.parse({ schemaVersion: GRID_SCHEMA_VERSION, hosts, targets });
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
      JSON.parse(TARGETS_DATA_JSON) as unknown,
    ),
  );
  return cached;
}

/**
 * The known gap the grid records for `feature` on a build target that is not one of its hosts, or
 * `undefined` when it records none (spec sections 4.2 and 7).
 */
export function targetGap(
  grid: Grid,
  target: NonHostTargetId,
  feature: TargetGapFeature,
): TargetGap | undefined {
  // Widened, so that the comparison still reads as one while a single feature can have gaps.
  const wanted: string = feature;
  return grid.targets[target]?.gaps.find((gap) => gap.feature === wanted);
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
 * The evidence gate (spec sections 3 and 8): whether a statement's form may be used without the
 * author's opt-in. A native mapping is on by default even while unverified, unless an evaluation of
 * it failed: that is live evidence against the mapping, and it holds until a re-run passes and the
 * failing record is replaced. A projection is on by default only once verified. An unavailable
 * feature never is.
 */
function gatePasses(
  implementation: ScopedSupport['implementation'],
  verified: boolean,
  failed: readonly EvaluationEvidence[],
): boolean {
  switch (implementation) {
    case 'native':
      return failed.length === 0;
    case 'projection':
      return verified;
    case 'unavailable':
      return false;
  }
}

/**
 * The grid's answer for one skill feature on one host.
 * - `verified`: the evidence includes a passing evaluation and no failing one.
 * - `enabledByDefault`: whether the evidence gate passes (see {@link gatePasses}) and the statement
 *   does not require the author's choice (spec section 5.4).
 * - `failedEvaluations`: the evaluations in the statement's evidence that failed. Where the
 *   statement is a native mapping, these are why it is off by default, and a build reports them.
 */
export interface SupportAnswer {
  readonly support: ScopedSupport;
  readonly verified: boolean;
  readonly enabledByDefault: boolean;
  readonly failedEvaluations: readonly EvaluationEvidence[];
}

function answer(support: ScopedSupport): SupportAnswer {
  const verified = isVerified(support.evidence);
  const failed = failedEvaluations(support.evidence);
  return {
    support,
    verified,
    enabledByDefault:
      gatePasses(support.implementation, verified, failed) && support.requiresAuthorChoice !== true,
    failedEvaluations: failed,
  };
}

/**
 * How `host` supports an MCP feature for servers of a plugin or of a user's or project's
 * configuration, or `undefined` where the grid records nothing about MCP on that host.
 */
export function mcpSupport(
  grid: Grid,
  host: HostId,
  feature: McpFeature,
  location: 'plugin' | 'config',
): SupportAnswer | undefined {
  const statement = grid.hosts[host].mcp?.[feature];
  const scope = location === 'plugin' ? 'plugin' : 'project';
  return statement && answer(forScope(statement, scope, `mcp.${feature} on ${host}`));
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
 * `enabledByDefault` applies the evidence gate to the moment's availability (see
 * {@link gatePasses}): a native event is usable by default unless an evaluation of it failed, a
 * synthesized moment only once verified, an unavailable one never. `failedEvaluations` lists the
 * failed evaluations in the moment's own evidence.
 */
export function momentSupport(
  grid: Grid,
  host: HostId,
  moment: MomentId,
):
  | (MomentEntry & {
      readonly verified: boolean;
      readonly enabledByDefault: boolean;
      readonly failedEvaluations: readonly EvaluationEvidence[];
    })
  | undefined {
  const entry = grid.hosts[host].hooks.moments[moment];
  if (entry === undefined) {
    return undefined;
  }
  const verified = isVerified(entry.evidence);
  const failed = failedEvaluations(entry.evidence);
  const enabledByDefault = gatePasses(entry.implementation, verified, failed);
  return { ...entry, verified, enabledByDefault, failedEvaluations: failed };
}

/**
 * The evidence a statement is read with, and whether it verifies it: the statement's own when it
 * cites any, otherwise what it inherits from its enclosing entry. A `conclusive` characterisation
 * counts only toward the statement it is attached to, so inherited evidence is read as inherited
 * (see {@link isVerified}).
 */
function ownOrInherited<E extends readonly Evidence[]>(
  own: E | undefined,
  inherited: E,
): { readonly evidence: E; readonly verified: boolean } {
  return own === undefined
    ? { evidence: inherited, verified: isVerified(inherited, 'inherited') }
    : { evidence: own, verified: isVerified(own) };
}

/**
 * Whether `host` grants `power` at `moment`, with the evidence that applies: the power's own when
 * it cites any, otherwise the moment's, which a conclusive characterisation of the moment does not
 * verify. `undefined` when the moment is not recorded.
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
  return { ...grant, ...ownOrInherited(grant.evidence, entry.evidence) };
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

/** A per-hook setting that makes a failing hook block, with the evidence that applies to it. */
export interface FailureBlockingAnswer {
  readonly setting: string;
  readonly minHostVersion: string;
  readonly evidence: readonly Evidence[];
  readonly verified: boolean;
}

/**
 * The per-hook setting that makes a failing hook block `moment` on `host`, or `undefined` when the
 * grid records none. Its evidence is its own, else the block power's, else the moment's; only its
 * own can be verified by a conclusive characterisation.
 */
export function failureBlockingSetting(
  grid: Grid,
  host: HostId,
  moment: MomentId,
): FailureBlockingAnswer | undefined {
  const entry = grid.hosts[host].hooks.moments[moment];
  const setting = entry?.powers.block.failureBlockingSetting;
  if (entry === undefined || setting === undefined) {
    return undefined;
  }
  return {
    setting: setting.setting,
    minHostVersion: setting.minHostVersion,
    ...ownOrInherited(setting.evidence, entry.powers.block.evidence ?? entry.evidence),
  };
}

/** How a tool entry matched a name: its exact `tool`, one of its `aliases`, or its `pattern`. */
type ToolMatch = 'tool' | 'alias' | 'pattern';

/** Whether a pattern matches the whole tool name (patterns are anchored at both ends). */
function patternMatches(pattern: string, tool: string): boolean {
  return new RegExp(`^(?:${pattern})$`).test(tool);
}

/** The entry for `tool` in one list: an exact name or alias beats a pattern; the first match wins. */
function findToolEntry(
  entries: readonly ToolEntry[],
  tool: string,
): { readonly entry: ToolEntry; readonly matchedBy: ToolMatch } | undefined {
  const exact = entries.find((entry) => entry.tool === tool);
  if (exact !== undefined) {
    return { entry: exact, matchedBy: 'tool' };
  }
  const alias = entries.find((entry) => entry.aliases?.includes(tool) === true);
  if (alias !== undefined) {
    return { entry: alias, matchedBy: 'alias' };
  }
  const pattern = entries.find(
    (entry) => entry.pattern !== undefined && patternMatches(entry.pattern, tool),
  );
  return pattern === undefined ? undefined : { entry: pattern, matchedBy: 'pattern' };
}

/**
 * Where one tool stands in a moment's tool scope.
 * - `status`: `excluded` (documented as not delivered), `observed` (seen in a run, not documented
 *   as covered) or `covered` (documented or evaluated as delivered).
 * - `matchedBy`: whether the entry names the tool, lists it as an alias, or matches it by pattern.
 */
export interface ToolCoverageAnswer {
  readonly status: 'covered' | 'excluded' | 'observed';
  readonly entry: ToolEntry;
  readonly matchedBy: ToolMatch;
  readonly evidence: readonly Evidence[];
  readonly verified: boolean;
}

/**
 * Where `tool`, in the host's own tool name, stands in the tool scope of `moment` on `host`. The
 * lists are consulted in the order excluded, observed, covered, so a tool documented or seen as
 * missing is never read as covered. `undefined` when the moment, its tool scope or the tool is not
 * recorded: an unlisted tool is not covered (spec section 6.6). An entry that cites no evidence
 * inherits the tool scope's, else the moment's, and is not verified by a conclusive
 * characterisation it inherits.
 */
export function toolCoverage(
  grid: Grid,
  host: HostId,
  moment: MomentId,
  tool: string,
): ToolCoverageAnswer | undefined {
  const entry = grid.hosts[host].hooks.moments[moment];
  const scope = entry?.toolScope;
  if (entry === undefined || scope === undefined) {
    return undefined;
  }
  // The tool scope's own evidence is still inherited from a tool entry's point of view.
  const inherited = scope.evidence ?? entry.evidence;
  const lists = [
    ['excluded', scope.excluded],
    ['observed', scope.observed ?? []],
    ['covered', scope.covered],
  ] as const;
  for (const [status, entries] of lists) {
    const found = findToolEntry(entries, tool);
    if (found !== undefined) {
      return { status, ...found, ...ownOrInherited(found.entry.evidence, inherited) };
    }
  }
  return undefined;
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
 * `host`. An excluded tool is never delivered; otherwise the observed or covered entry for the tool
 * states it. `undefined` when the grid does not record the tool there, or records no failed-call
 * fact for it.
 */
export function failedCallCoverage(
  grid: Grid,
  host: HostId,
  tool: string,
): FailedCallAnswer | undefined {
  const coverage = toolCoverage(grid, host, 'after-tool', tool);
  if (coverage === undefined) {
    return undefined;
  }
  const { evidence, verified } = coverage;
  if (coverage.status === 'excluded') {
    return { coversFailedCalls: false, delivered: false, evidence, verified };
  }
  const fact = coverage.entry.coversFailedCalls;
  return fact === undefined
    ? undefined
    : { coversFailedCalls: fact, delivered: fact === true, evidence, verified };
}
