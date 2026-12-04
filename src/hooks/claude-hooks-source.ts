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
 * - **Lenient** ({@link parseClaudeHooksSource}) — the document as written, unvalidated, with a
 *   typed view of its events and matcher blocks ({@link ClaudeHooksSource}). The Cursor and Gemini
 *   converters read the source this way because each decides for itself what to do with content
 *   Claude would reject (Cursor drops it; Gemini passes it through).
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
// Lenient: the document as written, with a typed view of its hooks
// ---------------------------------------------------------------------------

/** A JSON value: what a document becomes when serialized as JSON and read back. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** One element of a matcher block's `hooks` list that is an object, as written. */
interface ClaudeHookEntryView {
  readonly type?: unknown;
  readonly command?: unknown;
}

/**
 * The fields a converter reads from one matcher block. Each is present iff the block has it, with
 * its value as written; `hooks` keeps only the list's object elements, and is absent when the
 * block's `hooks` is not a list.
 */
export interface ClaudeHookBlockFields {
  readonly matcher?: unknown;
  readonly description?: unknown;
  readonly hooks?: readonly ClaudeHookEntryView[];
}

/** One matcher block of an event's list that is an object. */
interface ClaudeHookBlockView extends ClaudeHookBlockFields {
  /**
   * The block object itself, inside {@link ClaudeHooksSource.document}. A converter that passes
   * the document through edits its own copy here (see {@link copyClaudeHooksSourceAsJson}).
   */
  readonly node: Record<string, unknown>;
}

/** One event under `hooks` whose value is a list, with that list's object blocks in order. */
interface ClaudeHookEventView {
  readonly name: string;
  readonly blocks: readonly ClaudeHookBlockView[];
}

declare const readFromSource: unique symbol;

/**
 * The hooks source as the lenient reading returns it: the document exactly as written, plus a
 * typed view of the parts converters interpret. Only {@link readClaudeHooksSource} builds one, so a
 * converter that takes this type cannot be handed a raw string or an unread value.
 *
 * The view leaves out what no converter can map: a `hooks` that is not an object, an event whose
 * value is not a list, a block or entry that is not an object. That content stays in `document`
 * for a converter that passes it through.
 *
 * @typeParam Document - The document's type: `unknown` as parsed, {@link JsonValue} once copied as
 *   JSON.
 */
export interface ClaudeHooksSource<Document = unknown> {
  readonly [readFromSource]: true;
  /** The document as written (`null` for an empty one). */
  readonly document: Document;
  /** The events under `hooks` whose value is a list, in authored order. */
  readonly events: readonly ClaudeHookEventView[];
}

/**
 * Whether a value can have named fields read from it: any non-null object, arrays included.
 * Reading a field of anything else yields nothing a converter uses.
 */
function isObjectValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Read one block's fields, each present iff the block has it. */
function viewBlock(node: Record<string, unknown>): ClaudeHookBlockView {
  const { matcher, description, hooks } = node;
  return {
    node,
    ...(matcher !== undefined && { matcher }),
    ...(description !== undefined && { description }),
    ...(Array.isArray(hooks) && { hooks: hooks.filter(isObjectValue) }),
  };
}

/**
 * Build the lenient reading of an already-parsed hooks document. Nothing is rejected and the
 * document is not copied or changed.
 *
 * @param document - The parsed document, as written.
 */
export function readClaudeHooksSource<Document>(document: Document): ClaudeHooksSource<Document> {
  const hooks = isObjectValue(document) ? document['hooks'] : undefined;
  const events = isObjectValue(hooks)
    ? Object.entries(hooks).flatMap(([name, blocks]): ClaudeHookEventView[] =>
        Array.isArray(blocks)
          ? [{ name, blocks: blocks.filter(isObjectValue).map(viewBlock) }]
          : [],
      )
    : [];
  return { document, events } as unknown as ClaudeHooksSource<Document>;
}

/**
 * Parse YAML hook source without validating its shape (see the module comment). Converters for
 * other hosts read the source this way because each has its own, established handling of content
 * outside the Claude shape: Cursor drops what it cannot map, Gemini passes it through.
 *
 * @param yamlContent - Raw YAML string (contents of `hooks/claude.yaml` or `.yml`).
 * @returns The document as written, with its typed view.
 * @throws `Error` if the YAML itself is malformed.
 */
export function parseClaudeHooksSource(yamlContent: string): ClaudeHooksSource {
  return readClaudeHooksSource<unknown>(parseYaml(yamlContent));
}

/**
 * A separate copy of the source as JSON (a JSON round trip of its document), with the view read
 * over the copy, so a converter can edit blocks through `node` without touching the original. Values
 * reached through a YAML alias become separate copies, and values JSON cannot hold take their JSON
 * form, exactly as when the document is serialized.
 *
 * @param source - The source to copy.
 * @throws `TypeError` if the document cannot be serialized as JSON (for example a cycle).
 */
export function copyClaudeHooksSourceAsJson(
  source: ClaudeHooksSource,
): ClaudeHooksSource<JsonValue> {
  const copy = JSON.parse(JSON.stringify(source.document)) as JsonValue;
  return readClaudeHooksSource(copy);
}
