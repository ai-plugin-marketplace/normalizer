/** Validate trial definitions before creating consumer projects or launching a host. */
import { readFile } from 'node:fs/promises';
import { z } from 'zod';

/** Paths are relative to evals/fixtures and cannot escape to machine configuration. */
const fixturePath = z.string().regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/);
/** Each criterion states its observation and numeric bound without executable grading code. */
const check = z
  .object({
    observation: z.string().min(1),
    group: z.string().min(1),
    min: z.number().int().optional(),
    max: z.number().int().nonnegative().optional(),
    denominator: z.number().int().positive().optional(),
  })
  .strict();
/** Characterisations preserve disagreement rather than choosing a pass/fail by majority. */
const criterion = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pass-fail'), checks: z.array(check).min(1) }).strict(),
  z
    .object({
      kind: z.literal('conclusive'),
      observation: z.string().min(1),
      agreement: z.number().int().positive(),
      extendTo: z.number().int().positive(),
      maxRunMultiplier: z.literal(1.5),
    })
    .strict(),
]);
/** Arm identity is scoped to its host so the same comparison can be expressed independently. */
const armIdentity = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  host: z.enum(['claude', 'codex']),
});
/** Ready arms have all material needed for a trial; pending arms cannot claim fixture availability. */
const armSchema = z.discriminatedUnion('status', [
  armIdentity
    .extend({
      status: z.literal('ready'),
      fixture: fixturePath,
      n: z.number().int().positive(),
      prompts: z
        .array(
          z
            .object({
              id: z.string().min(1),
              text: z.string().min(1),
              group: z.string().min(1),
              availableWhen: z.string().optional(),
              expected: z
                .object({ nativeTool: z.string().min(1), input: z.record(z.string(), z.unknown()) })
                .strict()
                .optional(),
            })
            .strict(),
        )
        .min(1),
      canaries: z.array(z.string().min(1)).min(1),
      steps: z
        .array(
          z
            .object({
              prompt: z.string().min(1),
              resume: z.boolean(),
              // Context pressure belongs to one turn; filenames cannot escape the copied workspace.
              contextFile: z
                .string()
                .regex(/^[a-zA-Z0-9_-]+\.txt$/)
                .optional(),
              autoCompactPercent: z.number().int().min(1).max(100).optional(),
              autoCompactWindow: z.number().int().min(100000).max(1000000).optional(),
              contextOnly: z.boolean().optional(),
              modelAutoCompactTokenLimit: z.number().int().positive().optional(),
            })
            .strict(),
        )
        .optional(),
      mcp: z.boolean().optional(),
      // Codex arms may install the fixture as a plugin outside the workspace instead of as
      // project skills; the trial and its criterion are otherwise unchanged.
      installation: z.enum(['project', 'plugin']).optional(),
      // False keeps activation projection but registers nothing that re-injects context after
      // compaction, isolating what the host's own compaction summary retains.
      restoreAfterCompaction: z.boolean().optional(),
      unverified: z.array(z.string()).optional(),
    })
    .strict(),
  armIdentity
    .extend({
      status: z.literal('pending'),
      plannedTrials: z.number().int().positive(),
      reason: z.string().min(1),
    })
    .strict(),
]);
/** Supported evaluations keep their host comparisons together without enabling unavailable fixtures. */
const manifestSchema = z
  .object({
    id: z.union([
      z.literal(1),
      z.literal(2),
      z.literal(4),
      z.literal(5),
      z.literal(11),
      z.literal(13),
      z.literal(14),
      z.literal(15),
    ]),
    title: z.string().min(1),
    design: z.array(z.string().min(1)).optional(),
    criterion,
    arms: z.array(armSchema).min(1),
  })
  .strict()
  .superRefine((value, context) => {
    const identities = value.arms.map((arm) => `${arm.host}:${arm.id}`);
    if (new Set(identities).size !== identities.length) {
      context.addIssue({ code: 'custom', message: 'Duplicate host/arm id' });
    }
    for (const arm of value.arms) {
      if (
        (value.id === 14 || value.id === 15) &&
        arm.status === 'ready' &&
        arm.prompts.some((prompt) => !prompt.expected)
      ) {
        context.addIssue({
          code: 'custom',
          message: 'Before-tool trials require an expected operation',
        });
      }
      if (
        (value.id === 2 && arm.host !== 'claude') ||
        ((value.id === 1 || value.id === 11 || value.id === 13) && arm.host !== 'codex')
      ) {
        context.addIssue({ code: 'custom', message: 'Evaluation/host mismatch' });
      }
      if (arm.status === 'ready' && arm.installation === 'plugin' && arm.host !== 'codex') {
        context.addIssue({ code: 'custom', message: 'Plugin installation is Codex-only' });
      }
      if (
        arm.status === 'ready' &&
        arm.restoreAfterCompaction !== undefined &&
        !arm.steps?.some((step) => step.modelAutoCompactTokenLimit !== undefined)
      ) {
        context.addIssue({
          code: 'custom',
          message: 'restoreAfterCompaction requires a compaction step',
        });
      }
      if (
        arm.status === 'ready' &&
        new Set(arm.prompts.map((prompt) => prompt.id)).size !== arm.prompts.length
      ) {
        context.addIssue({ code: 'custom', message: 'Duplicate prompt id' });
      }
    }
  });

/** Validated immutable trial definition, stored before the first invocation. @internal */
export type IManifest = z.infer<typeof manifestSchema>;
/** Reject malformed definitions instead of using defaults that alter an experiment. @internal */
export function validateManifest(value: unknown): IManifest {
  return manifestSchema.parse(value);
}
/** Read a committed manifest from disk. @internal */
export async function loadManifest(file: string): Promise<IManifest> {
  return validateManifest(JSON.parse(await readFile(file, 'utf8')));
}
