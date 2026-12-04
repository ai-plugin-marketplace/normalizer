/**
 * Zod schemas for Claude Code target manifests.
 *
 * These schemas are internal to @ai-plugin-marketplace/core — they are not exported from the
 * package root. Per §3.4 of the architecture spec, this module must not import from any sibling
 * targets/<other>/ folder.
 *
 * Strictness policy: `.strict()` is used wherever the canonical JSON Schema sets
 * `additionalProperties: false`. `.loose()` (passthrough) is reserved for agent frontmatter,
 * which is free-form markdown context where authors may add platform-specific keys.
 *
 * schemaVersion: every top-level manifest schema accepts `schemaVersion` as an optional
 * unvalidated string per §9.4 and §12.2. Validators do not check it in v0.1.0; it is reserved
 * for future migrex adoption.
 */

import { z } from 'zod';

import { vendorManifestShape } from '../vendor-manifest.js';

// ---------------------------------------------------------------------------
// claudePluginManifestSchema
// ---------------------------------------------------------------------------

/**
 * Schema for `.claude-plugin/plugin.json`.
 *
 * The shared vendor manifest fields plus Claude's `outputStyles`, `lspServers` and `settings`.
 * Strict (`additionalProperties: false`).
 */
export const claudePluginManifestSchema = z
  .object({
    ...vendorManifestShape,

    /** Output style configuration. */
    outputStyles: z.record(z.string(), z.unknown()).optional(),

    /** LSP server configuration. */
    lspServers: z.record(z.string(), z.unknown()).optional(),

    /** Plugin settings configuration. */
    settings: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// claudeHooksFileSchema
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

// ---------------------------------------------------------------------------
// claudeAgentFrontmatterSchema
// ---------------------------------------------------------------------------

/**
 * Schema for the YAML frontmatter of `agents/*.md` files.
 *
 * Permissive (`.loose()` / passthrough) because frontmatter is free-form markdown context
 * where authors may add platform-specific keys. The transform layer (Stage 3) handles
 * tool-name lookup and its errors — `tools` here is an unvalidated string array.
 *
 * `schemaVersion` accepted but not validated per §9.4 / §12.2.
 */
export const claudeAgentFrontmatterSchema = z
  .object({
    /** Reserved for future migrex adoption. Accepted but not validated in v0.1.0. */
    schemaVersion: z.string().optional(),

    /** Agent display name. Required. */
    name: z.string(),

    /** What this agent does. Required. */
    description: z.string(),

    /**
     * Tools the agent may use. Unvalidated strings — the Claude tool enum is enforced in
     * Stage 3's transform layer, not here.
     */
    tools: z.array(z.string()).optional(),

    /** Model hint (e.g. 'opus', 'sonnet', 'haiku'). Not validated against an enum. */
    model: z.string().optional(),

    /** Display color hint. */
    color: z.string().optional(),
  })
  .loose();
