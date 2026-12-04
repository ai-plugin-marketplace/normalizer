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
