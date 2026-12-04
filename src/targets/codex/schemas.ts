/**
 * Zod schemas for the OpenAI Codex CLI target manifests.
 *
 * These schemas are internal to @ai-plugin-marketplace/core — they are not exported from the
 * package root. Per §3.4 of the architecture spec, this module must not import from any sibling
 * targets/<other>/ folder; the fields Codex shares with Claude and Cursor come from
 * `../vendor-manifest.ts`.
 *
 * Codex is an in-place marketplace target like Claude/Cursor: its plugin manifest lives at
 * `.codex-plugin/plugin.json` and is consumed in place (no `dist/` bundle, no mechanical
 * transform). The field list mirrors Claude's `.claude-plugin/plugin.json` with two
 * Codex-specific additions documented at developers.openai.com/codex/plugins/build:
 *
 *   - `interface` — an optional loose object describing the plugin's presentation in the Codex
 *     marketplace UI (displayName, category, capabilities, …). Loose because the field set is
 *     UI-driven and free to grow.
 *   - `apps` — an optional relative path string pointing at an apps directory.
 *
 * `skills`/`agents`/`commands`/`hooks` accept exactly what Claude accepts (relative path string,
 * array of relative path strings, or — for hooks/commands — an inline object). Codex has no
 * `outputStyles`, `lspServers` or `settings` field.
 *
 * @see https://developers.openai.com/codex/plugins/build
 */

import { z } from 'zod';

import { vendorManifestShape } from '../vendor-manifest.js';

// ---------------------------------------------------------------------------
// codexPluginManifestSchema
// ---------------------------------------------------------------------------

/**
 * Schema for `.codex-plugin/plugin.json`.
 *
 * The shared vendor manifest fields with Codex's optional `interface` (loose object) and `apps`
 * (relative path string) fields. Strict (`additionalProperties: false`) at the top level so
 * unknown keys are rejected.
 */
export const codexPluginManifestSchema = z
  .object({
    ...vendorManifestShape,

    /**
     * MCP server configuration — any relative path string or an inline record of server
     * configs. Codex differs from Claude and Cursor here: it does not require the path to end
     * in `.json`.
     */
    mcpServers: z.union([z.string().regex(/^\.\//), z.record(z.string(), z.unknown())]).optional(),

    /**
     * Apps — relative path string to an apps directory (Codex-specific). Must start with `./`.
     */
    apps: z.string().regex(/^\.\//).optional(),

    /**
     * Marketplace presentation metadata (displayName, category, capabilities, websiteURL,
     * defaultPrompt, brandColor, logo, screenshots, …). Loose: the field set is UI-driven and
     * free to grow, so unknown keys are tolerated rather than rejected.
     */
    interface: z.object({}).loose().optional(),
  })
  .strict();
