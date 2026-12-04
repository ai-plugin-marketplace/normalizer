/**
 * Finds the Claude tools a plugin's agents list that a host has no equivalent for.
 *
 * Agents name their tools in the Claude dialect. A host that renames tools drops the ones its
 * column of `CLAUDE_TOOL_EQUIVALENTS` lacks, and its validator warns about each. This module walks
 * the agents and finds the gaps; each host's validator reads an agent's `tools` list its own way
 * and words its own finding.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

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
 * For each `.md` file directly under `<pluginDir>/agents/`, list the tools it names that are not
 * keys of `hostTools`, in file-listing order and then tools-list order.
 *
 * @param pluginDir - Absolute path to the plugin directory.
 * @param hostTools - The host's Claude tool → host tool lookup table.
 * @param readTools - Reads the Claude tool names an agent file's content lists. Whatever it throws
 *   propagates.
 */
export function agentToolsWithoutEquivalent(
  pluginDir: string,
  hostTools: Readonly<Record<string, string>>,
  readTools: (content: string) => readonly string[],
): AgentToolGap[] {
  const agentsDir = path.join(pluginDir, 'agents');
  if (!fs.existsSync(agentsDir)) return [];

  const gaps: AgentToolGap[] = [];
  for (const entry of fs.readdirSync(agentsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;

    const content = fs.readFileSync(path.join(agentsDir, entry.name), 'utf-8');
    const agentName = path.basename(entry.name, '.md');
    for (const tool of readTools(content)) {
      if (!(tool in hostTools)) gaps.push({ agentFile: entry.name, agentName, tool });
    }
  }
  return gaps;
}
