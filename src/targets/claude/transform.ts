/**
 * Mechanical transformations for the Claude Code target.
 *
 * Per §7.1 of the architecture spec, every function here is a pure function driven by
 * committed logic, bounded to the Claude target. No filesystem I/O; no cross-target
 * imports; no tool-name translation (Claude is the source dialect — §7.3).
 *
 * @see docs/specs/architecture.md §7.2, §12.4, §12.5
 */

import { parse as parseYaml } from 'yaml';
import type { ClaudeHooksFile } from './schemas.js';
import { claudeHooksFileSchema } from './schemas.js';

/**
 * Plugin-relative file name (under `hooks/`) of the Claude hooks artifact.
 *
 * Claude Code loads `<pluginDir>/hooks/hooks.json` on its own, so the toolkit writes Claude's
 * hooks there and the manifest carries no `hooks` field. That is also the only layout the Claude
 * desktop app syncs to remote (SSH) hosts: it refuses a plugin whose manifest has a `hooks` field.
 *
 * @see https://code.claude.com/docs/en/plugins-reference
 * @see docs/specs/hooks-json-autoload-collision.md
 *
 * @public
 */
export const CLAUDE_HOOKS_FILENAME = 'hooks.json';

/**
 * The hooks sources, relative to the plugin dir, that the toolkit compiles into Claude's hooks
 * file, in lookup order. A sentinel naming one of these marks a hooks file as toolkit-generated.
 *
 * @public
 */
export const CLAUDE_HOOKS_SOURCES: readonly string[] = Object.freeze([
  'hooks/claude.yaml',
  'hooks/claude.yml',
]);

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

/**
 * Serialize validated hooks data as pretty-printed JSON matching the current
 * `build-hooks.ts` output: 2-space indent, trailing newline.
 *
 * The source-only `schemaVersion` field is dropped: Claude's `hooks/hooks.json` may carry only
 * `$schema`, `description` and `hooks`, and the Claude desktop app leaves the hooks out of its
 * remote (SSH) plugin sync when the file has any other key.
 *
 * @param data - Validated {@link ClaudeHooksFile}.
 * @returns JSON string with 2-space indentation and a trailing `\n`.
 *
 * @public
 */
export function serializeClaudeHooksJson(data: ClaudeHooksFile): string {
  const { schemaVersion: _schemaVersion, ...hooksFile } = data;
  return JSON.stringify(hooksFile, null, 2) + '\n';
}

/**
 * Convenience: one-shot YAML string → JSON string conversion with validation.
 * Matches the end-to-end behavior of the current `src/build-hooks.ts`:
 * parse YAML, validate against the hooks schema, serialize as pretty JSON.
 *
 * @param yamlContent - Raw YAML string (contents of `hooks/claude.yaml`).
 * @returns Pretty-printed JSON string with trailing newline.
 * @throws `ZodError` if the parsed value does not match the hooks schema.
 * @throws `Error` if the YAML itself is malformed.
 *
 * @public
 */
export function convertClaudeHooksYamlToJson(yamlContent: string): string {
  return serializeClaudeHooksJson(parseClaudeHooksYaml(yamlContent));
}
