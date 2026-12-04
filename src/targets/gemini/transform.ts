/**
 * Pure mechanical transformations for the Gemini CLI target.
 *
 * Per spec §7.1, the transform layer is a pure function driven by a committed lookup table,
 * bounded to a single target. No I/O is performed here.
 *
 * @see docs/specs/architecture.md §7 (mechanical transformations)
 * @see docs/specs/architecture.md §12.4 (transform step + per-target folder layout)
 * @see docs/specs/architecture.md §12.5 (internal module shape)
 */

import { isObjectValue, parseClaudeHooksSource } from '../../hooks/claude-hooks-source.js';
import { claudeToolTableFor } from '../claude-tool-equivalents.js';
import type { GeminiToolName } from './schemas.js';

// ---------------------------------------------------------------------------
// Tool name lookup table
// ---------------------------------------------------------------------------

/**
 * Claude Code tool name → Gemini CLI tool name: Gemini's column of the shared
 * `CLAUDE_TOOL_EQUIVALENTS` table. Claude tools absent here have no Gemini equivalent.
 */
export const CLAUDE_TO_GEMINI_TOOLS: Readonly<Record<string, GeminiToolName>> =
  claudeToolTableFor('gemini');

// ---------------------------------------------------------------------------
// Single-tool translation
// ---------------------------------------------------------------------------

/**
 * Translate a single Claude Code tool name to its Gemini CLI equivalent.
 * Returns the Gemini tool name or `undefined` if there is no mapping.
 */
export function translateToolName(claudeToolName: string): GeminiToolName | undefined {
  return CLAUDE_TO_GEMINI_TOOLS[claudeToolName];
}

// ---------------------------------------------------------------------------
// Agent frontmatter rewriting
// ---------------------------------------------------------------------------

/**
 * Rewrite the `tools:` list in an agent `.md` file's YAML frontmatter from Claude Code
 * tool names to Gemini CLI equivalents. Tools with no mapping are dropped.
 *
 * Pure: takes a string, returns a string + metadata. No I/O.
 *
 * @param mdContent - Full content of the agent `.md` file.
 * @returns Rewritten content and the list of dropped Claude tool names (for diagnostics).
 */
export function rewriteAgentFrontmatterTools(mdContent: string): {
  content: string;
  droppedTools: string[];
} {
  const droppedTools: string[] = [];

  // Regex matches YAML frontmatter with a tools: block (exact port from build-standalone.ts)
  const rewritten = mdContent.replace(
    /^(---\n[\s\S]*?)(tools:\n)((?:\s+-\s+\S+\n)+)([\s\S]*?---)/m,
    (_match, before: string, toolsKey: string, toolsList: string, after: string) => {
      const translatedLines: string[] = [];

      for (const line of toolsList.split('\n')) {
        const toolMatch = /^\s+-\s+(\S+)/.exec(line);
        if (!toolMatch?.[1]) continue;

        const claudeTool = toolMatch[1];
        const geminiTool = CLAUDE_TO_GEMINI_TOOLS[claudeTool];

        if (geminiTool) {
          translatedLines.push(`  - ${geminiTool}`);
        } else {
          droppedTools.push(claudeTool);
        }
      }

      if (translatedLines.length === 0) {
        return `${before}tools: []\n${after}`;
      }

      return `${before}${toolsKey}${translatedLines.join('\n')}\n${after}`;
    },
  );

  return { content: rewritten, droppedTools };
}

// ---------------------------------------------------------------------------
// Hooks translation (Claude YAML → Gemini JSON)
// ---------------------------------------------------------------------------

/**
 * Map a Claude-dialect hooks source to Gemini's hooks file: a deep copy of the source with each
 * `matcher` translated from a Claude Code tool name to its Gemini CLI equivalent via
 * {@link CLAUDE_TO_GEMINI_TOOLS}.
 *
 * Everything else passes through unchanged, including events and keys Claude does not define, and
 * matchers that have no entry in the table (e.g. glob patterns, non-tool identifiers) — exact port
 * of `translateHooksForGemini` in `build-hooks.ts`.
 *
 * Pure: no I/O, no side-effects. The input object is never mutated.
 *
 * @typeParam T - The source's shape; the result has the same shape, as JSON.
 * @param source - The hooks source as written, from `parseClaudeHooksSource`.
 * @returns A JSON copy of the source with matcher strings translated for Gemini CLI.
 * @throws `TypeError` if the source is empty (`null`).
 *
 * @see https://geminicli.com/docs/extensions/reference/ — Gemini CLI hooks format
 * @see /Users/mnorth/Development/ai-plugin-marketplace-template/src/build-hooks.ts
 *      `translateHooksForGemini` (reference implementation)
 */
export function translateHooksForGemini<T>(source: T): T {
  // A JSON round trip, not a structural clone: the copy is what JSON serialization will emit, so
  // values reached through a YAML alias are copied separately and translated only where they sit
  // under `hooks`, and non-JSON values take their JSON form.
  const cloned = JSON.parse(JSON.stringify(source)) as T;
  if (cloned === null) throw new TypeError('The hooks source is empty.');
  const hooks = isObjectValue(cloned) ? cloned['hooks'] : undefined;
  if (!isObjectValue(hooks)) return cloned;

  for (const blocks of Object.values(hooks)) {
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks as unknown[]) {
      if (!isObjectValue(block) || typeof block['matcher'] !== 'string') continue;
      const translated = CLAUDE_TO_GEMINI_TOOLS[block['matcher']];
      if (translated !== undefined) block['matcher'] = translated;
    }
  }

  return cloned;
}

/**
 * One-shot conversion: parse a `hooks/claude.yaml` string, translate all tool-name
 * matchers for Gemini CLI, and serialize as pretty-printed JSON.
 *
 * The source is read as written (see `parseClaudeHooksSource`) and passed through: events, keys
 * and values Claude does not allow reach the Gemini file unchanged.
 *
 * Output format: 2-space indent, trailing newline — byte-identical to the output of
 * `convertHookFile(hooksDir, yamlFile, "gemini")` in the template's `build-hooks.ts`.
 *
 * Pure: no I/O.
 *
 * @param yamlContent - Raw YAML string (contents of `hooks/claude.yaml` or `.yml`).
 * @returns Pretty-printed JSON string with trailing newline.
 * @throws `Error` if the YAML is malformed.
 * @throws `TypeError` if the YAML document is empty.
 *
 * @see https://geminicli.com/docs/extensions/reference/ — Gemini CLI hooks format
 * @see /Users/mnorth/Development/ai-plugin-marketplace-template/src/build-hooks.ts
 *      `convertHookFile` (reference implementation, gemini branch)
 *
 * @public
 */
export function convertClaudeHooksYamlToGeminiJson(yamlContent: string): string {
  const translated = translateHooksForGemini(parseClaudeHooksSource(yamlContent));
  return JSON.stringify(translated, null, 2) + '\n';
}
