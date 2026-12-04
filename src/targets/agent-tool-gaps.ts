/**
 * Finds the Claude tools a plugin's agents list that a host has no equivalent for.
 *
 * Agents name their tools in the Claude dialect. A host that renames tools drops the ones its
 * column of `CLAUDE_TOOL_EQUIVALENTS` lacks, and its validator warns about each. This module does
 * the finding; each host's validator words its own finding.
 *
 * The frontmatter shape itself belongs to the Claude validator: an agent file with no frontmatter,
 * frontmatter that is not valid YAML, or no `tools` list yields no gaps here.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import { parse as parseYaml } from 'yaml';

/** One tool an agent lists that the host has no equivalent for. */
export interface AgentToolGap {
  /** The agent's file name under `agents/`, e.g. `reviewer.md`. */
  readonly agentFile: string;
  /** The agent's name: its file name without `.md`. */
  readonly agentName: string;
  /** The Claude tool name the host has no equivalent for. */
  readonly tool: string;
}

/**
 * Read the string entries of the `tools` list in a Markdown file's YAML frontmatter. Returns an
 * empty list when there is no frontmatter, it is not valid YAML, or it has no `tools` list.
 */
function frontmatterTools(content: string): string[] {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/m.exec(content);
  if (match === null) return [];

  let parsed: unknown;
  try {
    parsed = parseYaml(match[1] ?? '');
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return [];

  const tools: unknown = (parsed as Record<string, unknown>)['tools'];
  if (!Array.isArray(tools)) return [];
  return tools.filter((tool): tool is string => typeof tool === 'string');
}

/**
 * For each `.md` file directly under `<pluginDir>/agents/`, list the tools its frontmatter names
 * that are not keys of `hostTools`, in file-listing order and then tools-list order.
 *
 * @param pluginDir - Absolute path to the plugin directory.
 * @param hostTools - The host's Claude tool → host tool lookup table.
 */
export function agentToolsWithoutEquivalent(
  pluginDir: string,
  hostTools: Readonly<Record<string, string>>,
): AgentToolGap[] {
  const agentsDir = path.join(pluginDir, 'agents');
  if (!fs.existsSync(agentsDir)) return [];

  const gaps: AgentToolGap[] = [];
  for (const entry of fs.readdirSync(agentsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;

    const content = fs.readFileSync(path.join(agentsDir, entry.name), 'utf-8');
    const agentName = path.basename(entry.name, '.md');
    for (const tool of frontmatterTools(content)) {
      if (!(tool in hostTools)) gaps.push({ agentFile: entry.name, agentName, tool });
    }
  }
  return gaps;
}
