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
/** Only the commissioned waves have manifests; deferred hosts and evaluations cannot slip in. */
const manifestSchema = z
  .object({
    id: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(5), z.literal(11)]),
    host: z.enum(['claude', 'codex']),
    title: z.string().min(1),
    criterion,
    arms: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-z0-9-]+$/),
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
                  })
                  .strict(),
              )
              .min(1),
            canaries: z.array(z.string().min(1)).min(1),
            steps: z
              .array(z.object({ prompt: z.string().min(1), resume: z.boolean() }).strict())
              .optional(),
            autoCompactPercent: z.number().int().min(1).max(100).optional(),
            allowedTools: z.array(z.string().min(1)).optional(),
            sandbox: z.enum(['read-only', 'workspace-write']).optional(),
            mcp: z.boolean().optional(),
            unverified: z.array(z.string()).optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.id === 1 || value.id === 11) !== (value.host === 'codex')) {
      context.addIssue({ code: 'custom', message: 'Evaluation/host mismatch' });
    }
    if (new Set(value.arms.map((arm) => arm.id)).size !== value.arms.length) {
      context.addIssue({ code: 'custom', message: 'Duplicate arm id' });
    }
    for (const arm of value.arms) {
      if (new Set(arm.prompts.map((prompt) => prompt.id)).size !== arm.prompts.length) {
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
