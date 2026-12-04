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
 * - **Lenient** ({@link parseClaudeHooksSource}) — the same structure with the Claude-specific
 *   limits relaxed: any event name, any entry `type`, a missing or blank `command`, keys the Claude
 *   shape does not define, a missing `hooks` key, YAML keys left empty (null) where a list is
 *   expected, and an empty document. The Cursor and Gemini
 *   converters read the source this way because each decides for itself what to do with content
 *   Claude would reject (Cursor drops it; Gemini passes it through). Every document the strict
 *   reading accepts, the lenient one accepts with the same content.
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
// Lenient: the same structure, without Claude's limits
// ---------------------------------------------------------------------------

/** A hook entry as the lenient reading accepts it: `type` and `command` may be any string or absent. */
const sourceHookEntrySchema = z.looseObject({
  type: z.string().optional(),
  command: z.string().optional(),
});

/**
 * A matcher block as the lenient reading accepts it: its `hooks` list may be absent, or null (a
 * YAML key left empty).
 */
const sourceHookMatcherSchema = z.looseObject({
  matcher: z.string().optional(),
  description: z.string().optional(),
  hooks: z.array(sourceHookEntrySchema).nullish(),
});

/**
 * The lenient top level: any event name maps to a list of matcher blocks. `hooks` and each event's
 * list may be null (a YAML key left empty); `hooks` may also be absent.
 */
const claudeHooksSourceSchema = z.looseObject({
  hooks: z.record(z.string(), z.array(sourceHookMatcherSchema).nullable()).nullish(),
});

/**
 * The hooks source as the lenient reading returns it. Keys outside the Claude shape are kept, so a
 * converter that passes the source through still sees them. A {@link ClaudeHooksFile} is a
 * `ClaudeHooksSource`.
 */
export type ClaudeHooksSource = z.infer<typeof claudeHooksSourceSchema>;

/** One matcher block of a {@link ClaudeHooksSource}. */
export type ClaudeHookMatcherSource = z.infer<typeof sourceHookMatcherSchema>;

/**
 * Parse YAML hook source with the lenient reading described in the module comment. An empty
 * document reads as a source with no hooks.
 *
 * The document is returned as the YAML parser produced it, not as the schema rebuilds it: the
 * schema has no defaults or transforms and keeps unknown keys, so the two hold the same content,
 * but only the parser's object keeps the author's key order, which a pass-through converter
 * reproduces in its output.
 *
 * @param yamlContent - Raw YAML string (contents of `hooks/claude.yaml` or `.yml`).
 * @returns The source, with any keys outside the Claude shape kept, in authored order.
 * @throws `ZodError` if the document is not an object, or a known field has the wrong type (for
 *   example an event whose value is not a list of matcher blocks).
 * @throws `Error` if the YAML itself is malformed.
 */
export function parseClaudeHooksSource(yamlContent: string): ClaudeHooksSource {
  const document: unknown = parseYaml(yamlContent) ?? {};
  claudeHooksSourceSchema.parse(document);
  return document as ClaudeHooksSource;
}
