/**
 * Pure mechanical transformations for the Cursor target.
 *
 * Per spec §7.1, the transform layer is a pure function driven by committed lookup tables,
 * bounded to a single target. No I/O is performed here, and no file in this folder imports from
 * a sibling target folder (§3.4). The Claude-dialect source is read once, through the shared
 * `parseClaudeHooksSource` in `hooks/claude-hooks-source.ts`, and mapped object-to-object by
 * `toCursorHooks`, which narrows each part it reads.
 *
 * The Claude-dialect hook source (`hooks/claude.yaml`) is fanned out per target by the build
 * pipeline. Cursor's hook format differs from Claude's in three ways (spec §1):
 *
 * 1. **Top-level envelope** — Cursor requires `{ version: 1, hooks: { … } }`.
 * 2. **Event vocabulary** — camelCase and partly renamed (`preToolUse`, `postToolUse`, `stop`,
 *    `beforeSubmitPrompt`).
 * 3. **Entry shape** — Cursor's per-event value is a FLAT list of entries `{ command, type?,
 *    matcher? }`; Claude nests `{ matcher?, description?, hooks: [{ type, command }] }`.
 *
 * The conversion is structured around a named payload-shape adapter
 * (`adaptMatcherBlockToCursorEntries`) so the event-rename layer and the entry-reshape
 * layer are independently testable (spec §3.1).
 *
 * **Controller vs observer — by event.** For *observer* hooks (side-effect only: log / notify /
 * format-on-save — they ignore the stdin envelope and emit no control output) the event-rename +
 * matcher-translate + flatten is sufficient. For *controller* hooks that return a
 * block/deny/updated-input decision it is NOT: Cursor's handler contract diverges from Claude's on
 * every axis (stdin field names, stdout control shape, and an opposite fail-OPEN default). Since the
 * toolkit cannot introspect an opaque `command` to classify it, classification is static, by event:
 * the `GATING_EVENTS` set (`PreToolUse`, `UserPromptSubmit`) are treated as controllers and
 * their entries are rewritten to invoke the generated fail-closed shim runner
 * ({@link CURSOR_SHIM_FILENAME}) with `failClosed: true`. `PostToolUse`/`Stop` fire after the
 * decision point, cannot block, and stay on the byte-identical observer path (issue #37, spec
 * `cursor-controller-shim.md` §2.2 / §4).
 *
 * @see docs/specs/cursor-hooks-target.md §3 (architecture, committed tables, worked example)
 * @see docs/specs/cursor-controller-shim.md §2.2 (classification), §3.1 (shimmed entry), §4 (tables)
 * @see docs/specs/architecture.md §7 (mechanical transformations), §12.4–§12.5 (module shape)
 * @see https://cursor.com/docs/hooks.md — Cursor hook format
 */

import { isObjectValue, parseClaudeHooksSource } from '../../hooks/claude-hooks-source.js';
import { posixSingleQuote } from '../../shell-quoting.js';
import { claudeToolTableFor } from '../claude-tool-equivalents.js';
import { CURSOR_SHIM_FILENAME } from './shim-runner.js';
import type { CursorHookEvent } from './schemas.js';

// ---------------------------------------------------------------------------
// Committed lookup tables (spec §3.1 / architecture §7.1)
// ---------------------------------------------------------------------------

/**
 * Committed lookup table mapping Claude Code hook event names to Cursor hook event names.
 * A source event NOT present here has no faithful Cursor equivalent and is dropped from the
 * output (spec §2, §3.1). Per architecture §7.1 the table is committed in source.
 */
export const CLAUDE_TO_CURSOR_EVENTS: Readonly<Record<string, CursorHookEvent>> = {
  PreToolUse: 'preToolUse',
  PostToolUse: 'postToolUse',
  Stop: 'stop',
  UserPromptSubmit: 'beforeSubmitPrompt',
};

/**
 * Claude Code matcher tool name → Cursor tool type: Cursor's column of the shared
 * `CLAUDE_TOOL_EQUIVALENTS` table. Matchers with no entry here (e.g. `Glob`, `mcp__*`
 * patterns, arbitrary regex) pass through UNCHANGED — identical passthrough policy to
 * `translateHooksForGemini` (spec §3.1).
 */
export const CLAUDE_TO_CURSOR_TOOLS: Readonly<Record<string, string>> =
  claudeToolTableFor('cursor');

/**
 * Committed set of Claude source events that are **controllers** (gating): they fire before the
 * decision point and can deny an action, so their hooks are contract-translated through the
 * fail-closed shim (spec `cursor-controller-shim.md` §2.2). Events NOT in this set
 * (`PostToolUse`, `Stop`) are observers — they cannot block, so they keep the byte-identical
 * event-rename path. This is the single source of the split; adding a future gating event (e.g.
 * `PermissionRequest`) is a one-line addition here.
 */
export const GATING_EVENTS: ReadonlySet<string> = new Set<string>([
  'PreToolUse',
  'UserPromptSubmit',
]);

/**
 * The Cursor-side event names of the gating events — the images of `GATING_EVENTS` under
 * `CLAUDE_TO_CURSOR_EVENTS` (`preToolUse`, `beforeSubmitPrompt`). A converted Cursor document
 * carries a shimmed gating hook iff one of these keys holds a non-empty entry array, which is what
 * {@link cursorDocHasGatingHook} inspects — so "has a gating hook" is derived from the single parse
 * the converter already did, not a second re-parse of the source YAML.
 */
const GATING_CURSOR_EVENTS: ReadonlySet<CursorHookEvent> = new Set<CursorHookEvent>(
  [...GATING_EVENTS]
    .map((claudeEvent) => CLAUDE_TO_CURSOR_EVENTS[claudeEvent])
    .filter((cursorEvent): cursorEvent is CursorHookEvent => cursorEvent !== undefined),
);

// ---------------------------------------------------------------------------
// Cursor output types
// ---------------------------------------------------------------------------

/**
 * A single flat Cursor hook entry. Key order is significant for byte-stable serialization.
 * Observer entries: `command`, then `type` (when carried from the source entry), then `matcher`
 * (when the block had one) — matching the worked example in `cursor-hooks-target.md` §3.2. Shimmed
 * (gating) entries: `command` (the shim invocation), then `matcher`, then `failClosed: true` —
 * matching `cursor-controller-shim.md` §3.1 (they carry no `type`; Cursor defaults it to
 * `command`).
 */
interface CursorHookEntry {
  command: string;
  /** Carried from the source entry as authored. */
  type?: unknown;
  /** The translated source matcher; a non-string one is carried as authored. */
  matcher?: unknown;
  failClosed?: boolean;
}

/** The top-level Cursor hooks document this transform emits: `{ version: 1, hooks: { … } }`. */
interface CursorHooksDocument {
  version: 1;
  hooks: Partial<Record<CursorHookEvent, CursorHookEntry[]>>;
}

// ---------------------------------------------------------------------------
// Payload-shape adapter (spec §3.1)
// ---------------------------------------------------------------------------

/**
 * Convert one Claude matcher block into a flat list of Cursor entries — the named, independently
 * testable "adapt between different hook payload shapes" concern (spec §3.1).
 *
 * - Each element of the block's `hooks[]` array becomes one Cursor entry, preserving its
 *   `command` and (when present) `type`.
 * - The block's `matcher`, if present, is tool-name-translated via {@link CLAUDE_TO_CURSOR_TOOLS}
 *   (passthrough when absent from the table) and attached to EVERY emitted entry; a matcher-less
 *   block emits entries with NO `matcher` key.
 * - `description` is dropped (Cursor entries have no description field).
 *
 * Pure: no I/O, no mutation of the input.
 *
 * @param block - One element of a `hooks/claude.yaml` event array, as written. Anything that is not
 *   an object yields no entries.
 * @returns One Cursor entry per Claude `hooks[]` element (empty array when the block has none).
 */
export function adaptMatcherBlockToCursorEntries(block: unknown): CursorHookEntry[] {
  if (!isObjectValue(block)) return [];

  // The lookup keys by the matcher's string form (as a property lookup always has), so a matcher
  // authored as a non-string is translated by what it reads as and otherwise passes through as
  // authored.
  const { matcher, hooks: entries } = block;
  const translatedMatcher =
    // eslint-disable-next-line @typescript-eslint/no-base-to-string -- see the comment above
    matcher !== undefined ? (CLAUDE_TO_CURSOR_TOOLS[String(matcher)] ?? matcher) : undefined;

  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry: unknown) => {
    // Drop entries with a missing/blank command rather than inventing an empty string: emitting a
    // Cursor hook with `command: ''` would be a silently-broken hook. Dropping keeps the transform
    // total over malformed input, consistent with the "unsupported event is dropped" rule.
    if (!isObjectValue(entry)) return [];
    const { command, type } = entry;
    if (typeof command !== 'string' || command.trim() === '') return [];
    const cursorEntry: CursorHookEntry = { command };
    if (type !== undefined) cursorEntry.type = type;
    if (translatedMatcher !== undefined) cursorEntry.matcher = translatedMatcher;
    return [cursorEntry];
  });
}

/**
 * Rewrite one observer-shaped Cursor entry into a **shimmed controller entry** for a gating event
 * (spec `cursor-controller-shim.md` §3.1). The entry's `command` becomes an invocation of the
 * generated shim runner — `node "${CLAUDE_PLUGIN_ROOT:-.}/hooks/<shim>" <cursorEvent> -- '<original
 * command>'` — where the shim path is anchored to `${CLAUDE_PLUGIN_ROOT:-.}` (double-quoted,
 * expanded by the shell Cursor runs hook commands through) with a `:-.` fallback to the current
 * directory. Two consumption layouts are in play: an **installed plugin**, where Cursor sets
 * `CLAUDE_PLUGIN_ROOT` to the plugin's install path (confirmed only by Cursor staff forum posts,
 * not the official docs) so the invocation anchors to the plugin root regardless of cwd; and
 * **project-level/colocated** consumption (e.g. a project's own `.cursor/hooks.json`), where Cursor
 * does not set the variable at all — empirically verified against a real cursor-agent build — so an
 * unconditional `${CLAUDE_PLUGIN_ROOT}` would expand to an empty string and, combined with
 * `failClosed: true`, deny every gated tool call (issue #56). The `.` fallback resolves relative to
 * cwd, which for project-level hooks is the project root — matching the shim's colocated path and
 * preserving the previously-working behavior when the variable is unset. In the invocation, the
 * `--` sentinel separates the runner's own args from the handler command, and the handler command
 * is embedded as a **single POSIX-single-quoted token** so Cursor's shell tokenization preserves it
 * (with any of its own args and shell features) as one argument. The runner then runs that command
 * through a shell, matching Claude's `sh -c` execution. The translated `matcher` is preserved;
 * `failClosed: true` is added; `type` is dropped (Cursor defaults it to `command`). Key order:
 * `command`, `matcher?`, `failClosed`.
 *
 * @param entry - An observer Cursor entry from `adaptMatcherBlockToCursorEntries`.
 * @param cursorEvent - The (renamed) Cursor event this hook fires on — passed to the shim so it
 *   selects the correct translation table.
 * @returns The shimmed controller entry.
 */
function toShimmedEntry(entry: CursorHookEntry, cursorEvent: CursorHookEvent): CursorHookEntry {
  const shimmed: CursorHookEntry = {
    command: `node "\${CLAUDE_PLUGIN_ROOT:-.}/hooks/${CURSOR_SHIM_FILENAME}" ${cursorEvent} -- ${posixSingleQuote(entry.command)}`,
  };
  if (entry.matcher !== undefined) shimmed.matcher = entry.matcher;
  shimmed.failClosed = true;
  return shimmed;
}

/**
 * Whether a **converted** Cursor hooks document carries at least one **gating-event** hook with a
 * real entry — i.e. whether the build must additionally emit the shim runner + its sidecar (spec
 * §3.3). Derived from the document {@link convertClaudeHooksYamlToCursorJson} already produced (a
 * non-empty `GATING_CURSOR_EVENTS` key), so the build parses the source YAML exactly **once**
 * for Cursor rather than re-parsing it to answer this question. Behavior is identical to inspecting
 * the source directly: the converter emits a non-empty gating key iff a gating source event had ≥1
 * emittable entry.
 *
 * @param doc - The parsed Cursor hooks document (the object form of the converter's JSON output).
 * @returns `true` iff a gating Cursor event key holds ≥1 entry.
 *
 * @public
 */
export function cursorDocHasGatingHook(doc: unknown): boolean {
  if (typeof doc !== 'object' || doc === null) return false;
  const hooks = (doc as { hooks?: unknown }).hooks;
  if (typeof hooks !== 'object' || hooks === null) return false;
  const hooksRecord = hooks as Record<string, unknown>;
  for (const cursorEvent of GATING_CURSOR_EVENTS) {
    const entries = hooksRecord[cursorEvent];
    if (Array.isArray(entries) && entries.length > 0) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Top-level assembly + public API
// ---------------------------------------------------------------------------

/**
 * Map a Claude-dialect hooks source to the Cursor hooks document.
 *
 * Assembly (spec §3.1): iterate the source `hooks` map; for each event PRESENT in
 * `CLAUDE_TO_CURSOR_EVENTS`, rename it, run its matcher blocks through
 * `adaptMatcherBlockToCursorEntries`, concatenate the results, and add them under the
 * renamed key. Entries for a `GATING_EVENTS` event are additionally rewritten to invoke the
 * fail-closed shim (`toShimmedEntry`); observer events keep byte-identical entries. An event
 * NOT in the map is dropped (not emitted). The result is wrapped in `{ version: 1, hooks: { … } }`.
 *
 * Pure: no I/O, no mutation of the input.
 *
 * @param source - The hooks source as written, from `parseClaudeHooksSource`. Content Cursor cannot
 *   map (a non-object document or `hooks`, a non-list event value) is dropped.
 * @returns The Cursor hooks document.
 */
function toCursorHooks(source: unknown): CursorHooksDocument {
  const sourceHooks = isObjectValue(source) ? source['hooks'] : undefined;
  const events = isObjectValue(sourceHooks) ? Object.entries(sourceHooks) : [];

  const hooks: Partial<Record<CursorHookEvent, CursorHookEntry[]>> = {};
  for (const [claudeEvent, blocks] of events) {
    const cursorEvent = CLAUDE_TO_CURSOR_EVENTS[claudeEvent];
    if (cursorEvent === undefined) continue; // no faithful Cursor equivalent → drop
    if (!Array.isArray(blocks)) continue; // not a list of matcher blocks (e.g. left empty) → drop

    const entries = blocks.flatMap(adaptMatcherBlockToCursorEntries);
    // Gating events are controllers: rewrite each entry to invoke the fail-closed shim (spec
    // §3.1). Observer events (PostToolUse/Stop) keep their byte-identical entries.
    hooks[cursorEvent] = GATING_EVENTS.has(claudeEvent)
      ? entries.map((entry) => toShimmedEntry(entry, cursorEvent))
      : entries;
  }
  return { version: 1, hooks };
}

/**
 * One-shot conversion: parse a `hooks/claude.yaml` string, map it with `toCursorHooks`, and
 * serialize as pretty-printed JSON.
 *
 * The source is read as written: events Cursor has no equivalent for, entries with no usable
 * command, and anything else outside the shape Cursor can map are dropped rather than rejected.
 *
 * Output format: 2-space indent, trailing newline — byte-format identical to the Claude/Gemini
 * emitters so the pipeline freshness compare round-trips (spec §3.3).
 *
 * Pure: no I/O.
 *
 * @param yamlContent - Raw YAML string (contents of `hooks/claude.yaml` or `.yml`).
 * @returns Pretty-printed Cursor hooks JSON with a trailing newline.
 * @throws `Error` if the YAML is malformed.
 *
 * @see https://cursor.com/docs/hooks.md — Cursor hook format
 *
 * @public
 */
export function convertClaudeHooksYamlToCursorJson(yamlContent: string): string {
  return JSON.stringify(toCursorHooks(parseClaudeHooksSource(yamlContent)), null, 2) + '\n';
}
