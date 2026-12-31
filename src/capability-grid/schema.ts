/**
 * Schema of the capability grid: the single record of what each agent host supports.
 *
 * The grid is data. Transforms read it instead of encoding support decisions themselves, so every
 * statement in it carries the evidence it rests on, and the evidence alone decides whether the
 * statement counts as verified (see {@link isVerified}). The schema enforces the shapes that make
 * that decision possible: an evaluation names its host version, model and sample size, a fidelity
 * list obeys the spec's rules for implementation and fidelity, and no statement is accepted
 * without evidence.
 *
 * One JSON document per host lives under `data/`; {@link hostFileSchema} validates each one. The
 * known gaps of build targets that are not hosts live in `data/targets.json`, validated by
 * {@link targetsFileSchema}. {@link gridSchema} validates their assembly.
 *
 * This module is internal to the package. It is not exported from the package root.
 *
 * @see ../../docs/specs/unified-model.md section 4 (implementation and fidelity) and section 7
 *   (the capability grid)
 * @see ../../docs/capability-grid.md
 */
import { z } from 'zod';
import { FIDELITY_OUTCOMES } from '../outcome.js';
import type { FidelityOutcome, Implementation } from '../outcome.js';

/** Version of the grid's data format. A change that existing data cannot satisfy bumps it. */
export const GRID_SCHEMA_VERSION = 1;

/**
 * Hosts the grid describes, one data file each (spec section 4.2). Claude.ai is two hosts because
 * its chat surface and its Cowork surface support different things.
 */
export const HOST_IDS = ['claude-code', 'codex', 'claude-ai-chat', 'claude-ai-cowork'] as const;

/** Identifier of one host in the grid; see {@link HOST_IDS}. */
export type HostId = (typeof HOST_IDS)[number];

/**
 * Build targets that are not hosts of the grid (spec section 4.2), named as the package's build
 * targets are. The grid records only their known gaps, in a section of its own, so that nothing it
 * states about hosts applies to them.
 */
export const NON_HOST_TARGET_IDS = ['cursor', 'gemini', 'kiro', 'open-plugins', 'vercel'] as const;

/** Identifier of one build target outside the grid's hosts; see {@link NON_HOST_TARGET_IDS}. */
export type NonHostTargetId = (typeof NON_HOST_TARGET_IDS)[number];

/** Features a gap of a target outside the grid's hosts can concern, named as outcomes name them. */
const TARGET_GAP_FEATURES = ['skills.audience'] as const;

/** One feature a target gap concerns; see {@link TARGET_GAP_FEATURES}. */
export type TargetGapFeature = (typeof TARGET_GAP_FEATURES)[number];

/**
 * Where a skill is installed. Some host facts differ between a skill that lives in the project
 * and one delivered by an installed plugin (for example, whether workspace search can find it).
 */
const SKILL_SCOPES = ['project', 'plugin'] as const;

/** One installation scope; see {@link SKILL_SCOPES}. */
export type SkillScope = (typeof SKILL_SCOPES)[number];

/**
 * Moments of a session at which a hook can run (spec section 6.1). The ids are host-neutral; each
 * moment entry names the host event, if any, that delivers it.
 */
export const MOMENT_IDS = [
  'session-start',
  'prompt-submit',
  'before-tool',
  'after-tool',
  'permission-request',
  'before-compaction',
  'after-compaction',
  'subagent-start',
  'subagent-stop',
  'stop',
  'cwd-changed',
  'file-changed',
  'model-switched',
] as const;

/** One host-neutral moment; see {@link MOMENT_IDS}. */
export type MomentId = (typeof MOMENT_IDS)[number];

/** What a hook may do at a moment (spec section 6.1). */
export const POWER_IDS = [
  'observe',
  'add-context',
  'block',
  'change-input',
  'ask-user',
  'change-output',
] as const;

/** One hook power; see {@link POWER_IDS}. */
export type PowerId = (typeof POWER_IDS)[number];

/**
 * What MCP servers can ask of a host (spec section 10), named by what it applies to:
 * `transport.*` for how the host reaches a server, `text.*` for what it fills in within configured
 * values, `stdio.*` for local processes and `http.*` for remote servers.
 */
const MCP_FEATURES = [
  'transport.stdio',
  'transport.streamable-http',
  'transport.sse',
  'transport.websocket',
  'text.env',
  'text.plugin-root',
  'text.plugin-data',
  'text.project-dir',
  'text.user-option',
  'stdio.env-forward',
  'stdio.working-directory',
  'http.header-from-env',
  'http.headers-helper',
  'enabled',
  'tool-filter',
] as const;

/** One thing an MCP server can ask of a host; see {@link MCP_FEATURES}. */
export type McpFeature = (typeof MCP_FEATURES)[number];

/**
 * The ways dynamic context can be delivered (spec section 5.4): the host's own form, a hook that
 * detects activation and injects the output, or an instruction rewritten into the skill body.
 * Each is a separate statement, because each has its own evidence and its own default.
 */
const DYNAMIC_CONTEXT_MECHANISMS = ['native', 'hook', 'bodyRewrite'] as const;

/** One way of delivering dynamic context; see {@link DYNAMIC_CONTEXT_MECHANISMS}. */
export type DynamicContextMechanism = (typeof DYNAMIC_CONTEXT_MECHANISMS)[number];

const IMPLEMENTATIONS = [
  'native',
  'projection',
  'unavailable',
] as const satisfies readonly Implementation[];

/** How a host realises a feature; the vocabulary is shared with the rest of the package. */
const implementationSchema = z.enum(IMPLEMENTATIONS);

/**
 * The departures from the author's intent, as a set. `native` is not a fidelity outcome: full
 * fidelity is the empty list. Duplicates are rejected so that the list reads as a set.
 */
const fidelitySchema = z
  .array(z.enum(FIDELITY_OUTCOMES))
  .refine((outcomes) => new Set(outcomes).size === outcomes.length, {
    message: 'fidelity outcomes must not repeat',
  });

/** A calendar date in ISO 8601 form (`YYYY-MM-DD`): when the evidence was gathered or read. */
const isoDateSchema = z.iso.date();

/** A host release, as the host reports its own version. */
const hostVersionSchema = z.string().min(1);

/** Free text; never empty, so an optional note is either meaningful or absent. */
const textSchema = z.string().trim().min(1);

/**
 * A three-valued fact: established true, established false, or not established. Readers treat
 * `unknown` as the unsafe answer for the question being asked; the field's own documentation says
 * which answer that is.
 */
const triStateSchema = z.union([z.boolean(), z.literal('unknown')]);

/**
 * Where to read the evidence: a URL, or a path relative to the repository root such as an
 * evaluation manifest under `evals/manifests/`.
 */
const evidenceRefSchema = z.string().trim().min(1);

/**
 * The result an evaluation reached against the criterion fixed in its manifest. `conclusive` is
 * the passing result of a characterisation, which has a conclusive criterion instead of pass or
 * fail (spec section 8).
 */
const evaluationResultSchema = z.enum(['pass', 'fail', 'conclusive', 'inconclusive']);

/**
 * A run of a fixed evaluation against the real host. It is the only kind of evidence that can
 * verify a statement, so it must say which host release and model it ran on and how many trials
 * it counted: results hold per host version and model.
 */
const evaluationEvidenceSchema = z
  .object({
    kind: z.literal('evaluation'),
    ref: evidenceRefSchema,
    /** The arm of the evaluation manifest that produced this evidence. */
    arm: textSchema.optional(),
    hostVersion: hostVersionSchema,
    /** The model the host ran, as the host resolved it. */
    model: textSchema,
    /** Trials counted toward the result. */
    n: z.number().int().positive(),
    result: evaluationResultSchema,
    date: isoDateSchema,
    note: textSchema.optional(),
  })
  .strict();

/**
 * Evidence that never verifies a statement on its own (spec section 7):
 * - `documentation`: the host's own published documentation;
 * - `source`: reading the host's source code at a stated revision;
 * - `observation`: something seen in a live run that was not a passing evaluation of the
 *   statement, such as a smoke run or a fact recorded beside an evaluation's criterion.
 */
const unverifiedEvidenceSchema = z
  .object({
    kind: z.enum(['documentation', 'source', 'observation']),
    ref: evidenceRefSchema,
    hostVersion: hostVersionSchema.optional(),
    model: textSchema.optional(),
    /** Runs seen, for an observation. */
    n: z.number().int().positive().optional(),
    date: isoDateSchema,
    note: textSchema.optional(),
  })
  .strict();

/** One piece of evidence for a grid statement. */
export const evidenceSchema = z.discriminatedUnion('kind', [
  evaluationEvidenceSchema,
  unverifiedEvidenceSchema,
]);

/** One piece of evidence for a grid statement; see {@link evidenceSchema}. */
export type Evidence = z.infer<typeof evidenceSchema>;

/** Every statement cites at least one piece of evidence. */
const evidenceListSchema = z.array(evidenceSchema).min(1);

/** Evidence that a statement inherits from its enclosing entry when it cites none of its own. */
const inheritedEvidenceListSchema = evidenceListSchema.optional();

/**
 * Spec section 4: `unavailable` is always reported with exactly `[omitted]`, and `omitted`
 * appears with no other implementation.
 */
function checkImplementationFidelity(
  value: { implementation: Implementation; fidelity: readonly FidelityOutcome[] },
  ctx: z.RefinementCtx,
): void {
  if (value.implementation === 'unavailable') {
    if (value.fidelity.length !== 1 || value.fidelity[0] !== 'omitted') {
      ctx.addIssue({
        code: 'custom',
        path: ['fidelity'],
        message: 'an unavailable implementation has the fidelity list [omitted]',
      });
    }
  } else if (value.fidelity.includes('omitted')) {
    ctx.addIssue({
      code: 'custom',
      path: ['fidelity'],
      message: 'omitted appears only with an unavailable implementation',
    });
  }
}

const supportShape = {
  implementation: implementationSchema,
  fidelity: fidelitySchema,
  /** How the host expresses the feature, or how the projection assembles it. */
  mechanism: textSchema,
  /**
   * The spec requires the author's explicit choice before this form is used, whatever its
   * evidence (for example, the hook-based dynamic-context projection on Codex, spec section 5.4).
   */
  requiresAuthorChoice: z.boolean().optional(),
  evidence: evidenceListSchema,
};

/** One statement of support, without per-scope overrides. */
const scopedSupportSchema = z
  .object(supportShape)
  .strict()
  .superRefine(checkImplementationFidelity);

/**
 * How one host supports one skill feature (spec sections 5 and 7). A fact may differ by
 * installation scope; an override in `scopes` replaces the whole statement, with its own
 * evidence, for skills in that scope.
 *
 * A `projection` is subject to the evidence gate: it counts as verified, and is enabled by
 * default, only with a passing evaluation. A `native` mapping is enabled by default and stays
 * unverified until evaluated; a failing evaluation turns that default off. Either is off by default
 * when `requiresAuthorChoice` is set, and an override of such a statement must set it too.
 */
export const supportSchema = z
  .object({
    ...supportShape,
    scopes: z.partialRecord(z.enum(SKILL_SCOPES), scopedSupportSchema).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    checkImplementationFidelity(value, ctx);
    // The author's choice belongs to the host form, not to a scope (spec section 5.4), and an
    // override replaces the whole statement, so every override restates it.
    if (value.requiresAuthorChoice === true) {
      for (const [scope, override] of Object.entries(value.scopes ?? {})) {
        if (override.requiresAuthorChoice !== true) {
          ctx.addIssue({
            code: 'custom',
            path: ['scopes', scope, 'requiresAuthorChoice'],
            message: 'an override keeps the requiresAuthorChoice of its general statement',
          });
        }
      }
    }
  });

/** How one host supports one skill feature; see {@link supportSchema}. */
export type Support = z.infer<typeof supportSchema>;

/** One statement of support for one scope, or the general one with its overrides removed. */
export type ScopedSupport = z.infer<typeof scopedSupportSchema>;

/**
 * How a user or agent text names a skill on this host (spec section 5.2). `$plugin:name` is a
 * plugin skill qualified by its plugin's namespace.
 */
const invocationFormSchema = z
  .object({
    form: z.enum(['/name', '/plugin:name', '$name', '$plugin:name']),
    scope: z.enum(SKILL_SCOPES),
    detail: textSchema.optional(),
    evidence: evidenceListSchema,
  })
  .strict();

/** Checks that a relocated key names a target and that no other handling does. */
function checkRelocationTarget(
  value: { handling: 'emit' | 'relocate' | 'remove'; target?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (value.handling === 'relocate' && value.target === undefined) {
    ctx.addIssue({ code: 'custom', path: ['target'], message: 'a relocated key names its target' });
  }
  if (value.handling !== 'relocate' && value.target !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['target'],
      message: 'only a relocated key has a target',
    });
  }
}

const frontmatterHandlingShape = {
  handling: z.enum(['emit', 'relocate', 'remove']),
  /** Where a relocated key's meaning goes, such as another file and field. */
  target: textSchema.optional(),
  detail: textSchema.optional(),
  evidence: evidenceListSchema,
};

/**
 * What a build does with one non-floor `SKILL.md` frontmatter key for this host (spec section
 * 5.3): keep it, move its meaning to `target`, or drop it. Like {@link supportSchema}, it may
 * differ by installation scope.
 */
const frontmatterHandlingSchema = z
  .object({
    ...frontmatterHandlingShape,
    scopes: z
      .partialRecord(
        z.enum(SKILL_SCOPES),
        z.object(frontmatterHandlingShape).strict().superRefine(checkRelocationTarget),
      )
      .optional(),
  })
  .strict()
  .superRefine(checkRelocationTarget);

/** What a build does with one frontmatter key; see {@link frontmatterHandlingSchema}. */
export type FrontmatterHandling = z.infer<typeof frontmatterHandlingSchema>;

/**
 * Frontmatter handling for one host: per listed key, plus the rule for keys the grid does not
 * list. `unlisted` is absent when the host's treatment of other keys is not established.
 */
const frontmatterSchema = z
  .object({
    unlisted: z
      .object({
        handling: z.enum(['emit', 'remove']),
        detail: textSchema.optional(),
        evidence: evidenceListSchema,
      })
      .strict()
      .optional(),
    keys: z.record(z.string().min(1), frontmatterHandlingSchema),
  })
  .strict();

/**
 * How a skill activation shows up on this host, which is what a dynamic-context projection has
 * to detect (spec sections 5.4 and 7).
 * - `trigger`: implicit selection by the agent, explicit invocation by the user, or the state
 *   after compaction.
 * - `signal`: what a hook can see. `skill-tool` is a dedicated skill tool call; `file-read` and
 *   `shell-read` are reads of `SKILL.md` through a file or shell tool; `prompt-form` is only the
 *   invocation text in the submitted prompt; `none` is an activation gap with no hook-visible
 *   signal.
 */
const activationSchema = z
  .object({
    trigger: z.enum(['implicit', 'explicit', 'after-compaction']),
    signal: z.enum(['skill-tool', 'file-read', 'shell-read', 'prompt-form', 'none']),
    /** The event and matcher that see the signal, and its known gaps. */
    detail: textSchema.optional(),
    /** Present when the fact holds for one installation scope only. */
    scope: z.enum(SKILL_SCOPES).optional(),
    evidence: evidenceListSchema,
  })
  .strict();

/**
 * A host constraint on skill content beyond retention, such as a size cap on a skill body loaded
 * on explicit invocation (spec section 7, skill limits). Caps on what survives compaction are
 * retention entries instead.
 */
const limitSchema = z
  .object({
    /** Stable kebab-case name of what is limited, such as `explicit-load-body`. */
    subject: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    amount: z.number().int().positive(),
    unit: z.enum(['bytes', 'characters', 'tokens']),
    /** Which skills and which situation the limit applies to. */
    appliesTo: textSchema,
    scope: z.enum(SKILL_SCOPES).optional(),
    evidence: evidenceListSchema,
  })
  .strict();

/**
 * The host's retention of skill content after compaction (spec sections 5.4 and 7): which content,
 * in which situation, and whether it is kept, dropped or truncated. A retention limit states the
 * cap as `amount` and `unit`: a truncation always does, and a drop does when it happens beyond a
 * budget. The build report reads these entries to record where output may be lost.
 */
const retentionSchema = z
  .object({
    /** Stable kebab-case name of the retained content, such as `hook-context`. */
    subject: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    outcome: z.enum(['kept', 'dropped', 'truncated']),
    /** The cap beyond which content is truncated or dropped. */
    amount: z.number().int().positive().optional(),
    unit: z.enum(['bytes', 'characters', 'tokens']).optional(),
    /** The content and the compaction it applies to, and what is lost first. */
    appliesTo: textSchema,
    scope: z.enum(SKILL_SCOPES).optional(),
    evidence: evidenceListSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.amount === undefined) !== (value.unit === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: [value.amount === undefined ? 'amount' : 'unit'],
        message: 'a retention cap states both amount and unit',
      });
    }
    if (value.outcome === 'truncated' && value.amount === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['amount'],
        message: 'a truncation states the cap it truncates at',
      });
    }
  });

/** Everything the grid records about one host's skills. */
const skillEntrySchema = z
  .object({
    /** Who may invoke a skill (spec section 5.1). */
    audience: z
      .object({
        userOnly: supportSchema,
        agentOnly: supportSchema,
        both: supportSchema,
      })
      .strict(),
    /** Reaching agent-only content through a table of conditional reads (spec section 5.1). */
    conditionalRead: supportSchema,
    /**
     * Running a command on each activation and supplying its output (spec section 5.4), one
     * statement per delivery mechanism the grid knows about for this host.
     */
    dynamicContext: z
      .partialRecord(z.enum(DYNAMIC_CONTEXT_MECHANISMS), supportSchema)
      .refine((mechanisms) => Object.keys(mechanisms).length > 0, {
        message: 'record at least one dynamic-context mechanism',
      }),
    invocationForms: z.array(invocationFormSchema),
    frontmatter: frontmatterSchema,
    activation: z.array(activationSchema),
    retention: z.array(retentionSchema),
    limits: z.array(limitSchema),
  })
  .strict();

/**
 * A hook setting that changes whether a failing hook blocks the action: its name as written in
 * the host's hooks file, and the first host version that honours it.
 */
const failureBlockingSettingSchema = z
  .object({
    setting: textSchema,
    minHostVersion: hostVersionSchema,
    detail: textSchema.optional(),
    evidence: inheritedEvidenceListSchema,
  })
  .strict();

/**
 * Whether a host grants one power at one moment.
 * - `askProceeds` (on `ask-user`): whether answering "ask the user" lets the action go ahead, the
 *   unsafe case of spec section 6.4. `unknown` is read as "proceeds".
 * - `blocksOnHandlerFailure` (on `block`): whether the host, by default, blocks the action when
 *   the hook command exits with an error or times out. `unknown` is read as "does not block".
 * - `failureBlockingSetting` (on a granted `block` whose default is not `true`): a per-hook setting
 *   that makes a failing hook block, where the host has one; the default above is what happens
 *   without it. It inherits the power's evidence, then the moment's, when it cites none.
 */
const powerGrantSchema = z
  .object({
    granted: z.boolean(),
    askProceeds: triStateSchema.optional(),
    blocksOnHandlerFailure: triStateSchema.optional(),
    failureBlockingSetting: failureBlockingSettingSchema.optional(),
    detail: textSchema.optional(),
    evidence: inheritedEvidenceListSchema,
  })
  .strict();

/** Whether a host grants one power at one moment; see {@link powerGrantSchema}. */
export type PowerGrant = z.infer<typeof powerGrantSchema>;

/**
 * The six powers, each stated explicitly so that "not granted" is never confused with "unknown".
 */
const powersSchema = z
  .object({
    observe: powerGrantSchema,
    'add-context': powerGrantSchema,
    block: powerGrantSchema,
    'change-input': powerGrantSchema,
    'ask-user': powerGrantSchema,
    'change-output': powerGrantSchema,
  })
  .strict()
  .superRefine((powers, ctx) => {
    const { block } = powers;
    if (
      block.failureBlockingSetting !== undefined &&
      (!block.granted || block.blocksOnHandlerFailure === true)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['block', 'failureBlockingSetting'],
        message:
          'a failure-blocking setting applies to a granted block that does not already block on failure',
      });
    }
    for (const power of POWER_IDS) {
      const grant = powers[power];
      if (grant.askProceeds !== undefined && power !== 'ask-user') {
        ctx.addIssue({
          code: 'custom',
          path: [power, 'askProceeds'],
          message: 'askProceeds applies to ask-user only',
        });
      }
      if (power !== 'block') {
        for (const field of ['blocksOnHandlerFailure', 'failureBlockingSetting'] as const) {
          if (grant[field] !== undefined) {
            ctx.addIssue({
              code: 'custom',
              path: [power, field],
              message: `${field} applies to block only`,
            });
          }
        }
      }
    }
  });

/**
 * The safety facts the build checks in spec section 6.4 need at every moment where a hook runs:
 * a granted `block` states `blocksOnHandlerFailure`, and `ask-user` states `askProceeds`.
 */
function checkSafetyFacts(
  value: { powers: z.infer<typeof powersSchema> },
  ctx: z.RefinementCtx,
): void {
  const { block, 'ask-user': ask } = value.powers;
  if (block.granted && block.blocksOnHandlerFailure === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['powers', 'block', 'blocksOnHandlerFailure'],
      message: 'a granted block states blocksOnHandlerFailure (true, false or unknown)',
    });
  }
  if (ask.askProceeds === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['powers', 'ask-user', 'askProceeds'],
      message: 'ask-user states askProceeds (true, false or unknown)',
    });
  }
}

/** Patterns that match every tool name; nothing after one in a list could ever match. */
const MATCH_ALL_PATTERNS: ReadonlySet<string> = new Set(['.*', '.+', '(?:.*)', '(?:.+)']);

/**
 * One tool, or a family of tools, in a tool scope, in the host's own names.
 * - `tool`: an exact tool name, with any `aliases` the host also matches it by (such as `Edit` and
 *   `Write` for Codex's `apply_patch`). Aliases are matched as exact names.
 * - `pattern`: a regular expression matched against the whole tool name: it is anchored at both
 *   ends, so `mcp__.*` matches `mcp__fs__read_file` and `mcp__` matches nothing longer.
 * - `coversFailedCalls`: whether the after-tool moment also delivers that tool's failed calls;
 *   `unknown` is read as "not delivered".
 *
 * Within a list an exact name or alias wins over any pattern, and among patterns the first match
 * wins; a pattern that matches every name must therefore come last in its list.
 */
const toolEntrySchema = z
  .object({
    tool: textSchema.optional(),
    aliases: z.array(textSchema).min(1).optional(),
    pattern: textSchema.optional(),
    note: textSchema.optional(),
    coversFailedCalls: triStateSchema.optional(),
    evidence: inheritedEvidenceListSchema,
  })
  .strict()
  .superRefine((entry, ctx) => {
    if ((entry.tool === undefined) === (entry.pattern === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['tool'],
        message: 'a tool entry names exactly one of tool or pattern',
      });
    }
    if (entry.aliases !== undefined && entry.tool === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['aliases'],
        message: 'aliases belong to an entry that names a tool',
      });
    }
    if (entry.pattern !== undefined) {
      try {
        new RegExp(entry.pattern);
      } catch {
        ctx.addIssue({
          code: 'custom',
          path: ['pattern'],
          message: 'pattern is not a valid regular expression',
        });
      }
    }
  });

/** A list of tool entries in which no entry follows a pattern that matches every name. */
const toolListSchema = z.array(toolEntrySchema).superRefine((entries, ctx) => {
  const matchAll = entries.findIndex(
    (entry) => entry.pattern !== undefined && MATCH_ALL_PATTERNS.has(entry.pattern),
  );
  if (matchAll !== -1 && matchAll < entries.length - 1) {
    ctx.addIssue({
      code: 'custom',
      path: [matchAll + 1],
      message: 'no entry can follow a pattern that matches every tool name',
    });
  }
});

/** One tool or family of tools in a tool scope; see {@link toolEntrySchema}. */
export type ToolEntry = z.infer<typeof toolEntrySchema>;

/**
 * Which tools a tool-related moment covers (spec sections 6.6 and 7). An event's presence does
 * not establish coverage of every tool a hook may match.
 * - `covered` and `excluded`: tools the host documents or an evaluation establishes as delivered
 *   or not delivered.
 * - `observed`: tools whose behaviour at the moment was seen in a live run but which are not
 *   documented as covered, including a tool seen not to reach it. They are kept out of `covered`
 *   so that a hook relying on coverage never relies on them.
 * - `outputRewrite`: tools whose output a hook can rewrite at this moment.
 * - `outputConstraints`: limits on what the hook receives or may return.
 */
const toolScopeSchema = z
  .object({
    covered: toolListSchema,
    excluded: toolListSchema,
    observed: toolListSchema.optional(),
    outputRewrite: toolListSchema,
    outputConstraints: z.array(textSchema).optional(),
    evidence: inheritedEvidenceListSchema,
  })
  .strict();

const momentShape = {
  fidelity: fidelitySchema,
  powers: powersSchema,
  toolScope: toolScopeSchema.optional(),
  detail: textSchema.optional(),
  /** Evidence for the moment's availability; powers and tool scope inherit it unless they cite their own. */
  evidence: evidenceListSchema,
};

/** Only `unavailable` carries `omitted` (spec section 4). */
function checkNoOmitted(
  value: { fidelity: readonly FidelityOutcome[] },
  ctx: z.RefinementCtx,
): void {
  if (value.fidelity.includes('omitted')) {
    ctx.addIssue({
      code: 'custom',
      path: ['fidelity'],
      message: 'omitted appears only with an unavailable implementation',
    });
  }
}

/** The host has an event for the moment. */
const nativeMomentSchema = z
  .object({
    implementation: z.literal('native'),
    nativeEvent: textSchema,
    ...momentShape,
  })
  .strict()
  .superRefine((value, ctx) => {
    checkNoOmitted(value, ctx);
    checkSafetyFacts(value, ctx);
  });

/**
 * The front door raises the moment itself by comparing snapshots (spec section 6.5). A sampled
 * moment is always reported as `projection` with `late` and `weaker`.
 */
const synthesizedMomentSchema = z
  .object({
    implementation: z.literal('projection'),
    synthesis: textSchema,
    ...momentShape,
  })
  .strict()
  .superRefine((value, ctx) => {
    checkNoOmitted(value, ctx);
    checkSafetyFacts(value, ctx);
    for (const required of ['late', 'weaker'] as const) {
      if (!value.fidelity.includes(required)) {
        ctx.addIssue({
          code: 'custom',
          path: ['fidelity'],
          message: `a synthesized moment is reported as ${required}`,
        });
      }
    }
  });

/**
 * The host has no event for the moment and none is synthesized. It is reported with `[omitted]`
 * and grants no power.
 */
const unavailableMomentSchema = z
  .object({
    implementation: z.literal('unavailable'),
    ...momentShape,
    fidelity: z.tuple([z.literal('omitted')]),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const power of POWER_IDS) {
      if (value.powers[power].granted) {
        ctx.addIssue({
          code: 'custom',
          path: ['powers', power, 'granted'],
          message: 'an unavailable moment grants no power',
        });
      }
    }
  });

/** How a host delivers one moment, and which powers it grants there. */
export const momentEntrySchema = z.discriminatedUnion('implementation', [
  nativeMomentSchema,
  synthesizedMomentSchema,
  unavailableMomentSchema,
]);

/** How a host delivers one moment; see {@link momentEntrySchema}. */
export type MomentEntry = z.infer<typeof momentEntrySchema>;

/**
 * Hook support on one host. A moment that is absent has not been recorded yet. Failed-call
 * coverage describes what happens after a tool runs, so only the after-tool moment records it,
 * where every covered tool records it and an observed tool may.
 */
const hookEntrySchema = z
  .object({
    moments: z.partialRecord(z.enum(MOMENT_IDS), momentEntrySchema),
  })
  .strict()
  .superRefine((hooks, ctx) => {
    for (const [moment, entry] of Object.entries(hooks.moments)) {
      const scope = entry.toolScope;
      if (scope === undefined) {
        continue;
      }
      const lists = ['covered', 'excluded', 'observed', 'outputRewrite'] as const;
      for (const list of lists) {
        (scope[list] ?? []).forEach((tool, index) => {
          const isAfterToolCoverage = moment === 'after-tool' && list === 'covered';
          const mayRecord = moment === 'after-tool' && (list === 'covered' || list === 'observed');
          if (isAfterToolCoverage && tool.coversFailedCalls === undefined) {
            ctx.addIssue({
              code: 'custom',
              path: ['moments', moment, 'toolScope', list, index, 'coversFailedCalls'],
              message: 'each covered tool of the after-tool moment states coversFailedCalls',
            });
          }
          if (!mayRecord && tool.coversFailedCalls !== undefined) {
            ctx.addIssue({
              code: 'custom',
              path: ['moments', moment, 'toolScope', list, index, 'coversFailedCalls'],
              message:
                'failed-call coverage is recorded on covered or observed tools of the after-tool moment',
            });
          }
        });
      }
    }
  });

/** Everything the grid records about one host. */
const hostEntrySchema = z
  .object({
    skills: skillEntrySchema,
    hooks: hookEntrySchema,
    /**
     * MCP servers. Absent where nothing is recorded; every feature when present. A `project`
     * override holds for a user's configuration too.
     */
    mcp: z.record(z.enum(MCP_FEATURES), supportSchema).optional(),
  })
  .strict();

/** Everything the grid records about one host; see {@link hostFileSchema}. */
export type HostEntry = z.infer<typeof hostEntrySchema>;

/** One data file: the entry for a single host. */
export const hostFileSchema = z
  .object({
    schemaVersion: z.literal(GRID_SCHEMA_VERSION),
    host: z.enum(HOST_IDS),
    ...hostEntrySchema.shape,
  })
  .strict();

/**
 * A known gap of a build target outside the grid's hosts (spec sections 4.2 and 7): something the
 * model asks of a feature that the target cannot provide, as a sentence a diagnostic can quote, with
 * the evidence for it.
 */
const targetGapSchema = z
  .object({
    feature: z.enum(TARGET_GAP_FEATURES),
    gap: textSchema,
    evidence: evidenceListSchema,
  })
  .strict();

/** One known gap of a build target outside the grid's hosts; see {@link targetGapSchema}. */
export type TargetGap = z.infer<typeof targetGapSchema>;

/** A build target’s known gaps and documented questions that remain unverified. */
const targetEntrySchema = z
  .object({
    gaps: z.array(targetGapSchema),
    /** Documented questions whose runtime behavior has not yet been established. */
    unverified: z
      .array(
        z
          .object({
            feature: z.literal('mcp.remote'),
            detail: textSchema,
            evidence: evidenceListSchema,
          })
          .strict(),
      )
      .min(1)
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.gaps.length === 0 && value.unverified === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['gaps'],
        message: 'a target must record a gap or an unverified feature',
      });
    }
    const seen = new Set<string>();
    value.gaps.forEach((gap, index) => {
      if (seen.has(gap.feature)) {
        ctx.addIssue({
          code: 'custom',
          path: ['gaps', index, 'feature'],
          message: 'a target records at most one gap per feature',
        });
      }
      seen.add(gap.feature);
    });
  });

/** The grid's section for build targets outside its hosts, keyed by target. */
const targetsSchema = z.partialRecord(z.enum(NON_HOST_TARGET_IDS), targetEntrySchema);

/** The data file for build targets outside the grid's hosts, kept apart from every host file. */
export const targetsFileSchema = z
  .object({
    schemaVersion: z.literal(GRID_SCHEMA_VERSION),
    targets: targetsSchema,
  })
  .strict();

/**
 * The assembled grid: every host, keyed by id, and, apart from them, the known gaps of build
 * targets that are not hosts.
 */
export const gridSchema = z
  .object({
    schemaVersion: z.literal(GRID_SCHEMA_VERSION),
    hosts: z.record(z.enum(HOST_IDS), hostEntrySchema),
    targets: targetsSchema,
  })
  .strict();

/** The assembled grid; see {@link gridSchema}. */
export type Grid = z.infer<typeof gridSchema>;

/**
 * How a statement came by the evidence it is read with: cited by the statement itself, or inherited
 * from its enclosing entry because it cites none of its own (a power from its moment, a tool entry
 * from its tool scope).
 */
export type EvidenceAttachment = 'own' | 'inherited';

/**
 * Whether a statement's evidence verifies it: at least one evaluation reached a passing result,
 * and no evaluation failed. Documentation, source reading and observations never verify on their
 * own, and an inconclusive evaluation neither verifies nor refutes.
 *
 * A `pass` verifies the statement it is attached to and the statements that inherit it. A
 * `conclusive` characterisation verifies only the statement it is attached to: its criterion
 * establishes that one fact, so inherited evidence never counts it. A `fail` refutes whichever
 * statement reads it, own or inherited.
 */
export function isVerified(
  evidence: readonly Evidence[],
  attachment: EvidenceAttachment = 'own',
): boolean {
  let passed = false;
  for (const item of evidence) {
    if (item.kind !== 'evaluation') {
      continue;
    }
    if (item.result === 'fail') {
      return false;
    }
    if (item.result === 'pass' || (item.result === 'conclusive' && attachment === 'own')) {
      passed = true;
    }
  }
  return passed;
}

/** One evaluation cited as evidence; see {@link evidenceSchema}. */
export type EvaluationEvidence = Extract<Evidence, { kind: 'evaluation' }>;

/** The evaluations in `evidence` that failed, in the order cited. */
export function failedEvaluations(evidence: readonly Evidence[]): readonly EvaluationEvidence[] {
  return evidence.filter(
    (item): item is EvaluationEvidence => item.kind === 'evaluation' && item.result === 'fail',
  );
}
