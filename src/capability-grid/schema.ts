/**
 * Schema of the capability grid: the single record of what each agent host supports.
 *
 * The grid is data. Transforms read it instead of encoding support decisions themselves, so every
 * statement in it carries the evidence it rests on, and the evidence alone decides whether the
 * statement counts as verified (see {@link isVerified}). The schema enforces the shapes that make
 * that decision possible: an evaluation names its host version and sample size, a fidelity list
 * uses only the spec's outcome names, and no statement is accepted without evidence.
 *
 * One JSON document per host lives under `data/`; {@link hostFileSchema} validates each one and
 * {@link gridSchema} validates their assembly.
 *
 * This module is internal to the package. It is not exported from the package root.
 *
 * @see ../../docs/specs/unified-model.md section 7 (the capability grid)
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

/** A host release the evidence applies to, as the host reports its own version. */
const hostVersionSchema = z.string().min(1);

/** Free text; never empty, so an optional note is either meaningful or absent. */
const textSchema = z.string().trim().min(1);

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
 * verify a statement, so it must say which host release it ran on and how many trials it counted.
 */
const evaluationEvidenceSchema = z
  .object({
    kind: z.literal('evaluation'),
    ref: evidenceRefSchema,
    /** The arm of the evaluation manifest that produced this evidence. */
    arm: textSchema.optional(),
    hostVersion: hostVersionSchema,
    /** Trials counted toward the result. */
    n: z.number().int().positive(),
    result: evaluationResultSchema,
    date: isoDateSchema,
    note: textSchema.optional(),
  })
  .strict();

/**
 * Evidence that never verifies a statement on its own:
 * - `documentation`: the host's own published documentation;
 * - `source`: reading the host's source code at a stated revision;
 * - `observation`: something seen in a live run that was not a passing evaluation, such as a
 *   smoke run or a fact recorded beside an evaluation's criterion.
 */
const unverifiedEvidenceSchema = z
  .object({
    kind: z.enum(['documentation', 'source', 'observation']),
    ref: evidenceRefSchema,
    hostVersion: hostVersionSchema.optional(),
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
 * Rules shared by every statement of the form "implementation plus fidelity".
 *
 * An unavailable feature has no emitted form, so it has no fidelity either: what the normalizer
 * builds instead is the author's declared fallback, not a property of the host.
 */
function checkImplementationFidelity(
  value: { implementation: Implementation; fidelity: readonly FidelityOutcome[] },
  ctx: z.RefinementCtx,
): void {
  if (value.implementation === 'unavailable' && value.fidelity.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['fidelity'],
      message: 'an unavailable implementation has no fidelity; leave the list empty',
    });
  }
}

const supportShape = {
  implementation: implementationSchema,
  fidelity: fidelitySchema,
  /** How the host expresses the feature, or how the projection assembles it. */
  mechanism: textSchema,
  evidence: evidenceListSchema,
};

/**
 * How one host supports one skill feature (spec sections 5 and 7). A `projection` is subject to
 * the evidence gate: it counts as verified, and is enabled by default, only with a passing
 * evaluation. A `native` mapping is enabled by default and stays unverified until evaluated.
 */
export const supportSchema = z
  .object(supportShape)
  .strict()
  .superRefine(checkImplementationFidelity);

/** How one host supports one skill feature; see {@link supportSchema}. */
export type Support = z.infer<typeof supportSchema>;

/**
 * Support for one skill audience. A fact may differ by installation scope; an override replaces
 * the whole statement, with its own evidence, for skills in that scope.
 */
const audienceSupportSchema = z
  .object({
    ...supportShape,
    scopes: z.partialRecord(z.enum(SKILL_SCOPES), supportSchema).optional(),
  })
  .strict()
  .superRefine(checkImplementationFidelity);

/** How a user or agent text names a skill on this host (spec section 5.2). */
const invocationFormSchema = z
  .object({
    form: z.enum(['/name', '/plugin:name', '$name']),
    scope: z.enum(SKILL_SCOPES),
    detail: textSchema.optional(),
    evidence: evidenceListSchema,
  })
  .strict();

/**
 * What a build does with one non-floor `SKILL.md` frontmatter key for this host (spec section
 * 5.3): keep it, move its meaning to `target`, or drop it.
 */
const frontmatterHandlingSchema = z
  .object({
    handling: z.enum(['emit', 'relocate', 'remove']),
    /** Where a relocated key's meaning goes, such as another file and field. */
    target: textSchema.optional(),
    detail: textSchema.optional(),
    evidence: evidenceListSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.handling === 'relocate' && value.target === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['target'],
        message: 'a relocated key names its target',
      });
    }
    if (value.handling !== 'relocate' && value.target !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['target'],
        message: 'only a relocated key has a target',
      });
    }
  });

/**
 * How a skill activation shows up on this host, which is what a dynamic-context projection has
 * to detect (spec section 5.4).
 * - `trigger`: implicit selection by the agent, explicit invocation by the user, or the state
 *   after compaction.
 * - `signal`: what a hook can see. `skill-tool` is a dedicated skill tool call; `file-read` and
 *   `shell-read` are reads of `SKILL.md` through a file or shell tool; `prompt-form` is only the
 *   invocation text in the submitted prompt; `none` means no hook-visible signal.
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
 * A host limit on skill content, such as a cap on a loaded body or on what is retained after
 * compaction (spec section 7, retention limits).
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

/** Everything the grid records about one host's skills. */
const skillEntrySchema = z
  .object({
    /** Who may invoke a skill (spec section 5.1). */
    audience: z
      .object({
        userOnly: audienceSupportSchema,
        agentOnly: audienceSupportSchema,
        both: audienceSupportSchema,
      })
      .strict(),
    /** Reaching agent-only content through a table of conditional reads (spec section 5.1). */
    conditionalRead: supportSchema,
    /** Running a command on each activation and supplying its output (spec section 5.4). */
    dynamicContext: supportSchema,
    invocationForms: z.array(invocationFormSchema),
    frontmatter: z.record(z.string().min(1), frontmatterHandlingSchema),
    activation: z.array(activationSchema),
    limits: z.array(limitSchema),
  })
  .strict();

/**
 * Whether a host grants one power at one moment.
 * - `askProceeds`: answering "ask the user" lets the action go ahead, which is the unsafe case of
 *   spec section 6.4. Only meaningful for `ask-user`.
 * - `blocksOnHandlerFailure`: whether the host blocks the action when the hook command exits with
 *   an error or times out. Where the host offers this only through a documented per-hook setting,
 *   the value records what that setting achieves and `detail` names it. Only meaningful for
 *   `block`.
 */
const powerGrantSchema = z
  .object({
    granted: z.boolean(),
    askProceeds: z.boolean().optional(),
    blocksOnHandlerFailure: z.boolean().optional(),
    detail: textSchema.optional(),
    evidence: inheritedEvidenceListSchema,
  })
  .strict();

/** Whether a host grants one power at one moment; see {@link powerGrantSchema}. */
export type PowerGrant = z.infer<typeof powerGrantSchema>;

/** The six powers, each stated explicitly so that "not granted" is never confused with "unknown". */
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
    for (const power of POWER_IDS) {
      const grant = powers[power];
      if (grant.askProceeds !== undefined && power !== 'ask-user') {
        ctx.addIssue({
          code: 'custom',
          path: [power, 'askProceeds'],
          message: 'askProceeds applies to ask-user only',
        });
      }
      if (grant.blocksOnHandlerFailure !== undefined && power !== 'block') {
        ctx.addIssue({
          code: 'custom',
          path: [power, 'blocksOnHandlerFailure'],
          message: 'blocksOnHandlerFailure applies to block only',
        });
      }
    }
  });

/**
 * Which tools a tool-related moment covers (spec sections 6.6 and 7). Tool names are the host's
 * own. An event's presence does not establish coverage of every tool a hook may match.
 */
const toolScopeSchema = z
  .object({
    covered: z.array(textSchema),
    excluded: z.array(textSchema),
    /** Tools whose output a hook can rewrite at this moment. */
    outputRewrite: z.array(textSchema),
    /**
     * Per tool, by the host's tool name: whether the moment is delivered for a call of that tool
     * that failed. The key `*` states one answer for every tool the moment covers; a named tool's
     * own entry takes precedence over it. Recorded on the after-tool moment only; a tool with no
     * entry is not recorded.
     */
    coversFailedCalls: z.record(textSchema, z.boolean()).optional(),
    /** Known limits on what the hook receives or may return, such as a missing exit code. */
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

/** The host has an event for the moment. */
const nativeMomentSchema = z
  .object({
    implementation: z.literal('native'),
    nativeEvent: textSchema,
    ...momentShape,
  })
  .strict();

/**
 * The front door raises the moment itself by comparing snapshots (spec section 6.5). A sampled
 * moment is always reported as both `late` and `weaker`.
 */
const synthesizedMomentSchema = z
  .object({
    implementation: z.literal('projection'),
    synthesis: textSchema,
    ...momentShape,
  })
  .strict()
  .superRefine((value, ctx) => {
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

/** The host has no event for the moment and none is synthesized; every power is denied. */
const unavailableMomentSchema = z
  .object({
    implementation: z.literal('unavailable'),
    ...momentShape,
    fidelity: z.tuple([]),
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
 * coverage describes what happens after a tool runs, so only the after-tool moment records it.
 */
const hookEntrySchema = z
  .object({
    moments: z.partialRecord(z.enum(MOMENT_IDS), momentEntrySchema),
  })
  .strict()
  .superRefine((hooks, ctx) => {
    for (const [moment, entry] of Object.entries(hooks.moments)) {
      if (moment !== 'after-tool' && entry.toolScope?.coversFailedCalls !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['moments', moment, 'toolScope', 'coversFailedCalls'],
          message: 'failed-call coverage is recorded on the after-tool moment only',
        });
      }
    }
  });

/** Everything the grid records about one host. */
const hostEntrySchema = z
  .object({
    skills: skillEntrySchema,
    hooks: hookEntrySchema,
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

/** The assembled grid: every host, keyed by id. */
export const gridSchema = z
  .object({
    schemaVersion: z.literal(GRID_SCHEMA_VERSION),
    hosts: z.record(z.enum(HOST_IDS), hostEntrySchema),
  })
  .strict();

/** The assembled grid; see {@link gridSchema}. */
export type Grid = z.infer<typeof gridSchema>;

/**
 * Whether a statement's evidence verifies it: at least one evaluation reached a passing result
 * (`pass`, or `conclusive` for a characterisation), and no evaluation failed. Documentation,
 * source reading and observations never verify on their own, and an inconclusive evaluation
 * neither verifies nor refutes.
 */
export function isVerified(evidence: readonly Evidence[]): boolean {
  let passed = false;
  for (const item of evidence) {
    if (item.kind !== 'evaluation') {
      continue;
    }
    if (item.result === 'fail') {
      return false;
    }
    if (item.result === 'pass' || item.result === 'conclusive') {
      passed = true;
    }
  }
  return passed;
}
