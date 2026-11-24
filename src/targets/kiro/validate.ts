/** Validate the selected Kiro power format and agent tool translations.
 * The normalizer selects plugin.json when present, without fallback. This policy extends Kiro’s
 * documented metadata preference to validation and bundling; loader precedence is unverified.
 * POWER.md retains its legacy validation and migration warning.
 * @see https://kiro.dev/docs/powers/installation/
 * @see https://kiro.dev/docs/powers/create/
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import { parse as parseYaml } from 'yaml';

import type { Finding } from '../../findings.js';
import { mcpServerProblem } from '../agent-plugins-mcp.js';
import { openPluginsMcpSchema } from '../agent-plugins-schemas.js';
import { CLAUDE_TO_KIRO_TOOLS } from './transform.js';
import {
  kiroMcpConfigSchema,
  kiroPluginManifestSchema,
  kiroPowerMdFrontmatterSchema,
} from './schemas.js';

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Build a hard `schema-invalid` Finding scoped to `pluginName`. */
function hardSchemaFinding(pluginName: string, message: string, hint?: string): Finding {
  const finding: Finding = {
    severity: 'hard',
    code: 'schema-invalid',
    plugin: pluginName,
    message,
  };
  if (hint !== undefined) {
    finding.hint = hint;
  }
  return finding;
}

/** Build a hard `name-consistency` Finding scoped to `pluginName`. */
function hardNameFinding(pluginName: string, message: string, hint?: string): Finding {
  const finding: Finding = {
    severity: 'hard',
    code: 'name-consistency',
    plugin: pluginName,
    message,
  };
  if (hint !== undefined) {
    finding.hint = hint;
  }
  return finding;
}

/** Build a soft `schema-invalid` Finding scoped to `pluginName`. */
function softSchemaFinding(pluginName: string, message: string, hint?: string): Finding {
  const finding: Finding = {
    severity: 'soft',
    code: 'schema-invalid',
    plugin: pluginName,
    message,
  };
  if (hint !== undefined) {
    finding.hint = hint;
  }
  return finding;
}

// ---------------------------------------------------------------------------
// POWER.md validation
// ---------------------------------------------------------------------------

/**
 * Validate POWER.md frontmatter:
 *   - Parse YAML between `---` markers.
 *   - Validate against `kiroPowerMdFrontmatterSchema`.
 *   - Verify `name` matches `path.basename(pluginDir)`.
 *
 * Returns zero findings when POWER.md is absent (envelope-adherence owns that check).
 */
function validatePowerMd(pluginDir: string, pluginName: string): Finding[] {
  const powerMdPath = path.join(pluginDir, 'POWER.md');
  if (!fs.existsSync(powerMdPath)) return [];

  const content = fs.readFileSync(powerMdPath, 'utf-8');

  // Extract frontmatter block between leading `---` markers.
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/m.exec(content);
  if (fmMatch === null) {
    return [
      hardSchemaFinding(
        pluginName,
        `POWER.md has no frontmatter block`,
        `add a YAML frontmatter block between --- markers at the top of POWER.md with required fields: name, description, version`,
      ),
    ];
  }

  const frontmatterYaml = fmMatch[1] ?? '';
  let parsed: unknown;
  try {
    parsed = parseYaml(frontmatterYaml);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return [
      hardSchemaFinding(
        pluginName,
        `POWER.md frontmatter YAML parse error: ${msg}`,
        `fix the YAML syntax in the POWER.md frontmatter`,
      ),
    ];
  }

  const result = kiroPowerMdFrontmatterSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    return [
      hardSchemaFinding(
        pluginName,
        `POWER.md frontmatter does not match schema — ${issues}`,
        `ensure POWER.md frontmatter includes required fields: name, description, version`,
      ),
    ];
  }

  // Name-consistency check: frontmatter name must match the plugin directory name.
  const frontmatterName = result.data.name;
  if (frontmatterName !== pluginName) {
    return [
      hardNameFinding(
        pluginName,
        `POWER.md frontmatter name '${frontmatterName}' does not match plugin directory '${pluginName}'`,
        `set the name field in POWER.md frontmatter to '${pluginName}'`,
      ),
    ];
  }

  return [];
}

// ---------------------------------------------------------------------------
// mcp.json validation
// ---------------------------------------------------------------------------

/**
 * If `mcp.json` exists, validate it against the selected power format.
 * Missing file → no finding (envelope-adherence owns that check).
 */
function validateMcpJson(pluginDir: string, pluginName: string, portable: boolean): Finding[] {
  const mcpPath = path.join(pluginDir, 'mcp.json');
  if (!fs.existsSync(mcpPath)) return [];

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(mcpPath, 'utf-8')) as unknown;
  } catch {
    return [
      hardSchemaFinding(
        pluginName,
        `mcp.json is not valid JSON`,
        `fix the JSON syntax in mcp.json`,
      ),
    ];
  }

  const result = (portable ? openPluginsMcpSchema : kiroMcpConfigSchema).safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    return [
      hardSchemaFinding(
        pluginName,
        `mcp.json does not match the Kiro MCP config schema — ${issues}`,
        portable
          ? `use the Agent Plugins mcp.json schema: https://agent-plugins.org/schemas/1.0.0/mcp.schema.json`
          : `ensure each entry in mcpServers is either a local server ({ command, args?, env? }) or a remote server ({ url, headers?, env?, oauth?, oauthScopes? }), using only the options Kiro documents (disabled, autoApprove, disabledTools, timeout, timeoutMs); see https://kiro.dev/docs/mcp/configuration/`,
      ),
    ];
  }

  if (portable) {
    // The shared Agent Plugins schema checks shape; these checks cover static transport semantics.
    const parsed = openPluginsMcpSchema.safeParse(raw);
    if (parsed.success) {
      return Object.entries(parsed.data.mcpServers).flatMap(([name, server]) => {
        const problem = mcpServerProblem(pluginDir, server);
        return problem === undefined
          ? []
          : [
              softSchemaFinding(
                pluginName,
                `mcp.json server ${JSON.stringify(name)} is invalid: ${problem}`,
              ),
            ];
      });
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// Agent tool-name translation warnings
// ---------------------------------------------------------------------------

/**
 * Extract the `tools` array from YAML frontmatter of a `.md` file.
 * Returns an empty array if the file has no frontmatter or no `tools` field.
 * Parse errors are silently ignored (the Claude validator owns frontmatter shape).
 */
function extractAgentTools(content: string): string[] {
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/m.exec(content);
  if (fmMatch === null) return [];

  const frontmatterYaml = fmMatch[1] ?? '';
  let parsed: unknown;
  try {
    parsed = parseYaml(frontmatterYaml);
  } catch {
    return [];
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('tools' in parsed) ||
    !Array.isArray((parsed as Record<string, unknown>)['tools'])
  ) {
    return [];
  }

  const tools = (parsed as Record<string, unknown>)['tools'] as unknown[];
  return tools.filter((t): t is string => typeof t === 'string');
}

/**
 * For each `.md` file directly under `agents/` (one level deep), emit a soft
 * `schema-invalid` finding for each tool name not present in `CLAUDE_TO_KIRO_TOOLS`.
 *
 * Severity is soft — unmapped tools are dropped from the Kiro bundle but do not
 * block the build.
 */
function validateAgentToolNames(pluginDir: string, pluginName: string): Finding[] {
  const agentsDir = path.join(pluginDir, 'agents');
  if (!fs.existsSync(agentsDir)) return [];

  const entries = fs.readdirSync(agentsDir, { withFileTypes: true });
  const findings: Finding[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;

    const agentName = entry.name.replace(/\.md$/, '');
    const agentPath = path.join(agentsDir, entry.name);
    const content = fs.readFileSync(agentPath, 'utf-8');
    const tools = extractAgentTools(content);

    for (const tool of tools) {
      if (!(tool in CLAUDE_TO_KIRO_TOOLS)) {
        findings.push(
          softSchemaFinding(
            pluginName,
            `agent '${agentName}' uses Claude tool '${tool}' which has no Kiro equivalent — it will be dropped from the Kiro bundle`,
            `remove '${tool}' from the tools list in agents/${entry.name}, or check the CLAUDE_TO_KIRO_TOOLS table for the correct Claude tool name`,
          ),
        );
      }
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Run Kiro-specific validators against a plugin directory.
 *
 * `pluginDir` is the absolute path to a `plugins/<name>/` directory.
 * All findings use `plugin: path.basename(pluginDir)`.
 *
 * Returns zero or more Findings. Callers combine these with other targets'
 * findings and the cross-target findings in the pipeline validator.
 *
 * @public
 */
export function validateKiroPlugin(pluginDir: string): Finding[] {
  const pluginName = path.basename(pluginDir);

  // The normalizer applies the documented metadata preference to the entire output format.
  const portable = fs.existsSync(path.join(pluginDir, 'plugin.json'));
  const manifestFindings: Finding[] = [];
  if (portable) {
    try {
      const parsed = kiroPluginManifestSchema.safeParse(
        JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')) as unknown,
      );
      if (!parsed.success) {
        manifestFindings.push(
          hardSchemaFinding(
            pluginName,
            `plugin.json does not match the Agent Plugins schema — ${parsed.error.message}`,
          ),
        );
      }
    } catch {
      manifestFindings.push(
        hardSchemaFinding(pluginName, 'plugin.json is not valid JSON or could not be read'),
      );
    }
  } else if (fs.existsSync(path.join(pluginDir, 'POWER.md'))) {
    manifestFindings.push(...validatePowerMd(pluginDir, pluginName));
    manifestFindings.push(
      softSchemaFinding(
        pluginName,
        'POWER.md uses the legacy Kiro power format; migrate to plugin.json and Agent Plugins mcp.json',
        'see https://kiro.dev/docs/powers/create/',
      ),
    );
  }
  return [
    ...manifestFindings,
    ...validateMcpJson(pluginDir, pluginName, portable),
    ...validateAgentToolNames(pluginDir, pluginName),
  ];
}
