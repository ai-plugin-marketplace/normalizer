/**
 * Shared portable-name grammar and native-target portability advisories.
 * The Open Plugins target enforces Agent Plugins 1.0.0 §5.5 as a hard manifest requirement.
 * Native Claude, Cursor and Codex validators use the same grammar only to advise on portability:
 * Finding.severity is always soft, so a name mismatch does not invalidate the native plugin.
 *
 * @see https://agent-plugins.org/specification.md
 * @see https://github.com/agentplugins/agent-plugins-spec/blob/v1.0.0/spec/1.0.0.md#55-plugin-name-constraints
 */

import { z } from 'zod';

import type { Finding } from '../findings.js';

// ---------------------------------------------------------------------------
// Open Plugins `name` grammar — the single source of truth
// ---------------------------------------------------------------------------

/** Maximum length of an Open Plugins `name` (Agent Plugins 1.0.0 §5.5). */
const OPEN_PLUGINS_NAME_MAX = 64;

/**
 * Char-class/anchor regex for the Open Plugins `name` grammar (Agent Plugins 1.0.0 §5.5): lowercase alphanumeric
 * plus `-`/`.`, with an alphanumeric start AND end. Equals Cursor's installed runtime regex
 * (empirical §5.2). The `--`/`..` prohibitions are applied separately in {@link isValidOpenPluginsName}.
 */
const OPEN_PLUGINS_NAME_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

/**
 * Whether `name` satisfies the full Open Plugins `name` grammar (Agent Plugins 1.0.0 §5.5): 1–64 chars, lowercase
 * alphanumeric plus `-` and `.`, alphanumeric start AND end, no consecutive `--`, no consecutive `..`.
 * A single character is legal.
 */
export function isValidOpenPluginsName(name: string): boolean {
  return (
    name.length >= 1 &&
    name.length <= OPEN_PLUGINS_NAME_MAX &&
    OPEN_PLUGINS_NAME_RE.test(name) &&
    !name.includes('--') &&
    !name.includes('..')
  );
}

/**
 * Zod schema for an Open Plugins `name` (Agent Plugins 1.0.0 §5.5), built from {@link isValidOpenPluginsName} so
 * the schema and the advisory predicate can never drift. Consumed by the `open-plugins` target
 * schema (where a violation is a HARD `schema-invalid`).
 */
export const openPluginsNameSchema = z
  .string()
  .refine(
    isValidOpenPluginsName,
    'name must be a valid Open Plugins name: 1–64 lowercase alphanumeric characters plus "-"/".", ' +
      'starting and ending alphanumeric, with no "--" or ".."',
  );

// ---------------------------------------------------------------------------
// Soft advisory builder
// ---------------------------------------------------------------------------

/**
 * Build a soft portability finding. The native plugin remains usable for its declared target.
 */
function conformanceAdvisory(pluginName: string, message: string, hint: string): Finding {
  return { severity: 'soft', code: 'open-plugins-conformance', plugin: pluginName, message, hint };
}

// ---------------------------------------------------------------------------
// Name-grammar portability advisory (Agent Plugins 1.0.0 §5.5)
// ---------------------------------------------------------------------------

/**
 * Advise (SOFT) when a native manifest `name` is legal for its target but violates the Open Plugins
 * name grammar — e.g. `a--b` or `abc-`, which the native scaffold-slug regex (`^[a-z][a-z0-9-]*$`)
 * accepts but Open Plugins rejects. Emits nothing when the name is absent, non-string, or already
 * Open-Plugins-valid.
 *
 * @param pluginName - Plugin identity for the finding's `plugin` field.
 * @param manifestRel - Relative manifest path for the message (e.g. `.claude-plugin/plugin.json`).
 * @param name - The manifest's declared `name` (read leniently from the raw JSON).
 */
export function nameGrammarConformanceFindings(
  pluginName: string,
  manifestRel: string,
  name: unknown,
): Finding[] {
  if (typeof name !== 'string' || isValidOpenPluginsName(name)) return [];
  return [
    conformanceAdvisory(
      pluginName,
      `${manifestRel}: name '${name}' is valid for your declared targets but is not a legal Open Plugins name (Open Plugins forbids "--"/".." and requires an alphanumeric start and end, max 64 chars).`,
      'To keep the plugin portable to Open Plugins, rename it to a value that also satisfies the Open Plugins grammar (the toolkit scaffold slug already does).',
    ),
  ];
}
