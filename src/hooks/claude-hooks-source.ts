/**
 * The hooks source a plugin authors once, in the Claude Code dialect (`hooks/claude.yaml`), and the
 * one place it is parsed.
 *
 * Every host's hooks file is generated from this source, so its shape is a cross-host concern and
 * lives here rather than under any single `targets/<host>/` module, which may not import each
 * other. The same shape is also Claude's own `hooks/hooks.json`, which is why the Claude target
 * validates that file against {@link claudeHooksFileSchema}.
 *
 * Two readings of the source exist:
 *
 * - **Strict** ({@link parseClaudeHooksYaml}) — the documented Claude hooks shape. Claude's own
 *   hooks file is built from this reading.
 * - **Lenient** ({@link parseClaudeHooksSource}) — the document as written, unvalidated. The
 *   Cursor and Gemini converters read the source this way because each decides for itself what to
 *   do with content Claude would reject (Cursor drops it; Gemini passes it through).
 *
 * @see https://code.claude.com/docs/en/hooks — Claude Code hook configuration
 */

import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Strict: the Claude hooks shape
// ---------------------------------------------------------------------------

/**
 * Known Claude Code hook event types. Unknown events are rejected at the schema level.
 *
 * @public
 */
export const claudeHookEventSchema = z.enum([
  'PreToolUse',
  'PostToolUse',
  'Stop',
  'UserPromptSubmit',
]);

/**
 * A single hook entry: a command to run.
 */
export const claudeHookEntrySchema = z
  .object({
    type: z.literal('command'),
    /** The shell command to run; Claude Code needs a non-blank one. */
    command: z.string().refine((c) => c.trim() !== '', { message: 'command must not be blank' }),
  })
  .strict();

/**
 * A hook matcher: optional regex filter + description + list of hook entries to run.
 */
export const claudeHookMatcherSchema = z
  .object({
    matcher: z.string().optional(),
    description: z.string().optional(),
    hooks: z.array(claudeHookEntrySchema),
  })
  .strict();

/**
 * Schema for Claude's `hooks/hooks.json`.
 *
 * Top level: `{ hooks: Record<ClaudeHookEvent, ClaudeHookMatcher[]> }`. Strict.
 * `schemaVersion` accepted but not validated per §9.4 / §12.2.
 *
 * @public
 */
export const claudeHooksFileSchema = z
  .object({
    /** Reserved for future migrex adoption. Accepted but not validated in v0.1.0. */
    schemaVersion: z.string().optional(),

    hooks: z.partialRecord(claudeHookEventSchema, z.array(claudeHookMatcherSchema)),
  })
  .strict();

/**
 * The validated contents of a hooks file in Claude's shape: hook events mapped to matcher blocks.
 *
 * @public
 */
export type ClaudeHooksFile = z.infer<typeof claudeHooksFileSchema>;

/**
 * Parse YAML hook source and validate against the Claude hooks schema.
 * Pure — takes a string, returns validated data. Throws `ZodError` on bad shape.
 *
 * @param yamlContent - Raw YAML string (contents of `hooks/claude.yaml`).
 * @returns Validated {@link ClaudeHooksFile}.
 * @throws `ZodError` if the parsed value does not match the hooks schema.
 * @throws `Error` if the YAML itself is malformed.
 *
 * @public
 */
export function parseClaudeHooksYaml(yamlContent: string): ClaudeHooksFile {
  const parsed: unknown = parseYaml(yamlContent);
  return claudeHooksFileSchema.parse(parsed);
}

// ---------------------------------------------------------------------------
// Lenient: the document as written
// ---------------------------------------------------------------------------

/**
 * Parse YAML hook source without validating its shape: the document exactly as the YAML parser
 * produced it, including content the Claude shape does not allow.
 *
 * Converters for other hosts read the source this way because each has its own, established
 * handling of content outside the Claude shape: Cursor drops what it cannot map, Gemini passes it
 * through. A converter narrows the parts it reads with {@link isObjectValue}; it never assumes
 * the shape.
 *
 * @param yamlContent - Raw YAML string (contents of `hooks/claude.yaml` or `.yml`).
 * @returns The parsed document (`null` for an empty one).
 * @throws `Error` if the YAML itself is malformed.
 */
export function parseClaudeHooksSource(yamlContent: string): unknown {
  return parseYaml(yamlContent);
}

/**
 * Whether a value from a leniently-read source can have named fields read from it: any non-null
 * object, arrays included. Reading a field of anything else yields nothing a converter uses.
 */
export function isObjectValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
