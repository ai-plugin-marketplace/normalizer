/**
 * Per-target validators for the Gemini CLI target.
 *
 * Responsibilities per §13 Phase A:
 *   1. Agent tool-name translation warnings — soft `schema-invalid` findings for
 *      Claude tool names that have no Gemini equivalent.
 *   2. gemini-extension.json schema validation — hard `schema-invalid` finding if
 *      the file exists but fails Zod parse.
 *
 * What is NOT validated here:
 *   - Envelope adherence (cross-target concern).
 *   - Shared agents/ frontmatter shape (Claude validator owns that).
 *   - dist/gemini/ freshness (cross-target freshness check).
 *
 * @see docs/specs/architecture.md §10 (validation contract)
 * @see docs/specs/architecture.md §8.1 (Finding types)
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import { parse as parseYaml } from 'yaml';

import type { Finding } from '../../findings.js';
import { agentToolsWithoutEquivalent } from '../agent-tool-gaps.js';
import { geminiExtensionManifestSchema } from './schemas.js';
import { CLAUDE_TO_GEMINI_TOOLS } from './transform.js';

// ---------------------------------------------------------------------------
// YAML frontmatter parsing
// ---------------------------------------------------------------------------

/**
 * Extract the YAML frontmatter block from a Markdown file's content.
 * Returns the parsed object or `undefined` if no frontmatter is present.
 */
function parseFrontmatter(content: string): Record<string, unknown> | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/m.exec(content);
  if (!match?.[1]) return undefined;
  const parsed: unknown = parseYaml(match[1]);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  return parsed as Record<string, unknown>;
}

/** The string entries of an agent's frontmatter `tools` list; throws if the frontmatter is not YAML. */
function agentTools(content: string): string[] {
  const tools = parseFrontmatter(content)?.['tools'];
  if (!Array.isArray(tools)) return [];
  return tools.filter((tool): tool is string => typeof tool === 'string');
}

// ---------------------------------------------------------------------------
// Check: agent tool-name translation warnings
// ---------------------------------------------------------------------------

/**
 * Any Claude tool an agent's frontmatter lists that has no entry in `CLAUDE_TO_GEMINI_TOOLS`
 * produces a soft `schema-invalid` finding indicating it will be dropped from the Gemini bundle.
 *
 * Soft findings describe portability concerns while leaving native-target content usable.
 */
function checkAgentToolTranslations(pluginDir: string, pluginName: string): Finding[] {
  return agentToolsWithoutEquivalent(pluginDir, CLAUDE_TO_GEMINI_TOOLS, agentTools).map(
    ({ agentName, tool }) => ({
      severity: 'soft',
      code: 'schema-invalid',
      plugin: pluginName,
      message: `agent '${agentName}' uses Claude tool '${tool}' which has no Gemini equivalent — it will be dropped from the Gemini bundle`,
      hint: `Remove '${tool}' from the agent's frontmatter tools list, or add a mapping in CLAUDE_TO_GEMINI_TOOLS if Gemini gains an equivalent tool.`,
    }),
  );
}

// ---------------------------------------------------------------------------
// Check: gemini-extension.json schema validation
// ---------------------------------------------------------------------------

/**
 * If `plugins/<name>/gemini-extension.json` exists, parse and validate it against
 * `geminiExtensionManifestSchema`. A parse failure produces a hard `schema-invalid`
 * finding. Absence of the file produces no finding (cross-target envelope-adherence
 * handles the missing-file case).
 */
function checkGeminiExtensionJson(pluginDir: string, pluginName: string): Finding[] {
  const manifestPath = path.join(pluginDir, 'gemini-extension.json');

  if (!fs.existsSync(manifestPath)) return [];

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as unknown;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return [
      {
        severity: 'hard',
        code: 'schema-invalid',
        plugin: pluginName,
        message: `gemini-extension.json is not valid JSON: ${msg}`,
        hint: 'Ensure gemini-extension.json is valid JSON.',
      },
    ];
  }

  const result = geminiExtensionManifestSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    return [
      {
        severity: 'hard',
        code: 'schema-invalid',
        plugin: pluginName,
        message: `gemini-extension.json failed schema validation: ${issues}`,
        hint: 'Ensure gemini-extension.json has a required string "name" field.',
      },
    ];
  }

  return [];
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Run Gemini-specific validators against a plugin directory.
 *
 * `pluginDir` is the absolute path to a `plugins/<name>/` directory.
 * All findings use `plugin: path.basename(pluginDir)`.
 *
 * @public
 */
export function validateGeminiPlugin(pluginDir: string): Finding[] {
  const pluginName = path.basename(pluginDir);
  return [
    ...checkAgentToolTranslations(pluginDir, pluginName),
    ...checkGeminiExtensionJson(pluginDir, pluginName),
  ];
}
