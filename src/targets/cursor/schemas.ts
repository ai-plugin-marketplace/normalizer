/**
 * Zod schemas for Cursor target manifests.
 *
 * Per §3.4 of the architecture spec, no file in this folder may import from a sibling target
 * folder; the manifest fields Cursor shares with Claude and Codex come from
 * `../vendor-manifest.ts`.
 *
 * Schema shapes derived from:
 * @see https://github.com/ai-plugin-marketplace/template/blob/main/schemas/plugin.json
 */

import { z } from 'zod';

import { vendorManifestShape } from '../vendor-manifest.js';

// ---------------------------------------------------------------------------
// cursorPluginManifestSchema
//
// Models .cursor-plugin/plugin.json: the shared vendor manifest fields plus the same
// `outputStyles`, `lspServers` and `settings` fields Claude accepts. Uses .strict() to enforce
// additionalProperties: false.
// ---------------------------------------------------------------------------

export const cursorPluginManifestSchema = z
  .object({
    ...vendorManifestShape,

    /**
     * Plugin homepage. Cursor differs from Claude and Codex here: it requires a parseable URL,
     * where the others accept any string.
     */
    homepage: z.url().optional(),

    /**
     * Hooks configuration. Cursor differs from Claude and Codex here: a hooks path needs a
     * non-empty file name before `.json`, so `./.json` is rejected.
     */
    hooks: z
      .union([z.string().regex(/^\.\/.+\.json$/), z.record(z.string(), z.unknown())])
      .optional(),

    outputStyles: z.record(z.string(), z.unknown()).optional(),
    lspServers: z.record(z.string(), z.unknown()).optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// cursorRuleFrontmatterSchema
//
// Models the YAML frontmatter found in Cursor .mdc rule files (e.g.
// plugins/skill-evaluator/rules/evaluation-protocol.mdc). The observed fields
// are: description, alwaysApply (boolean), globs (string[]). Additional fields
// are not strict because .mdc frontmatter is extensible by Cursor tooling.
// ---------------------------------------------------------------------------

export const cursorRuleFrontmatterSchema = z.object({
  description: z.string().optional(),
  alwaysApply: z.boolean().optional(),
  globs: z.string().array().optional(),
  schemaVersion: z.string().optional(),
});

// ---------------------------------------------------------------------------
// cursorHooksFileSchema
//
// Models the toolkit-generated hooks/cursor.json (spec docs/specs/cursor-hooks-target.md §3.4).
// Strict — validation is aligned with exactly what the Cursor hooks transform EMITS: the four
// events the Claude-dialect source can reach and flat command entries. Cursor-only events
// (beforeShellExecution, afterFileEdit, …) are out of scope (§2), so they are intentionally not
// accepted here. Extend cursorHookEntrySchema if we later emit timeout/loop_limit/failClosed.
// ---------------------------------------------------------------------------

/**
 * The Cursor hook event names this transform emits — the camelCase renames of the four
 * Claude-dialect source events (spec §3.1). Committed so the schema and the transform's event
 * table agree on one list.
 */
const CURSOR_HOOK_EVENTS = ['preToolUse', 'postToolUse', 'stop', 'beforeSubmitPrompt'] as const;

/** Union type of the Cursor hook event names the toolkit emits. */
export type CursorHookEvent = (typeof CURSOR_HOOK_EVENTS)[number];

/** Enum schema for the emitted Cursor hook event keys. */
const cursorHookEventSchema = z.enum(CURSOR_HOOK_EVENTS);

/**
 * A single flat Cursor hook entry. `command` is required; `type` (`'command'`) and `matcher`
 * are optional. `failClosed` is accepted on **shimmed controller entries** for gating events
 * (`preToolUse`/`beforeSubmitPrompt`), whose `command` invokes the generated
 * `hooks/cursor-shim.mjs` runner — see `docs/specs/cursor-controller-shim.md` §3.1. Strict — an
 * unknown per-entry field is still rejected.
 */
const cursorHookEntrySchema = z
  .object({
    command: z.string(),
    type: z.literal('command').optional(),
    matcher: z.string().optional(),
    failClosed: z.boolean().optional(),
  })
  .strict();

/**
 * Schema for `hooks/cursor.json`.
 *
 * Top level: `{ version: 1, hooks: Partial<Record<CursorHookEvent, CursorHookEntry[]>> }`.
 * Strict. `schemaVersion` accepted but not validated per §9.4 / §12.2.
 */
export const cursorHooksFileSchema = z
  .object({
    /** Reserved for future migrex adoption. Accepted but not validated in v0.1.0. */
    schemaVersion: z.string().optional(),

    version: z.literal(1),
    hooks: z.partialRecord(cursorHookEventSchema, z.array(cursorHookEntrySchema)),
  })
  .strict();
