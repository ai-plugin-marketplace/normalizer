/**
 * What each Claude Code tool is called on the other hosts, in one table.
 *
 * Plugins name tools in the Claude dialect (agent `tools:` lists, hook `matcher`s). Each host that
 * renames tools reads its column of {@link CLAUDE_TOOL_EQUIVALENTS}; a Claude tool with no entry in
 * a host's column has no equivalent there. The per-host lookup constants (`CLAUDE_TO_CURSOR_TOOLS`,
 * `CLAUDE_TO_GEMINI_TOOLS`, `CLAUDE_TO_KIRO_TOOLS`, and Cursor's inverse) are derived from this
 * table, so adding a tool or a host mapping is one edit here.
 *
 * The table lives directly under `targets/` because several host modules read it and host modules
 * may not import each other.
 */

/**
 * The hosts that rename Claude tools. A host absent here (Codex, for example) uses Claude's tool
 * names as they are.
 */
type ToolRenamingHost = 'cursor' | 'gemini' | 'kiro';

/**
 * Claude tool name → its name on each host that has an equivalent. Values are literal so each host
 * module can check its column against that host's own tool-name union.
 *
 * Cursor's column must stay one-to-one: the Cursor controller shim inverts it to translate Cursor
 * tool names back to Claude's.
 */
const CLAUDE_TOOL_EQUIVALENTS = {
  Read: { cursor: 'Read', gemini: 'read_file', kiro: 'read' },
  Write: { cursor: 'Write', gemini: 'write_file', kiro: 'write' },
  Edit: { cursor: 'Edit', gemini: 'replace', kiro: 'write' },
  Glob: { gemini: 'glob', kiro: 'glob' },
  Grep: { cursor: 'Grep', gemini: 'search_file_content', kiro: 'grep' },
  Bash: { cursor: 'Shell', gemini: 'run_shell_command', kiro: 'shell' },
  Agent: { gemini: 'activate_skill', kiro: 'delegate' },
} as const satisfies Readonly<Record<string, Partial<Record<ToolRenamingHost, string>>>>;

type EquivalentRow = (typeof CLAUDE_TOOL_EQUIVALENTS)[keyof typeof CLAUDE_TOOL_EQUIVALENTS];

/**
 * The tool names a host's column holds. Distributes over a union of hosts, so a host chosen at run
 * time types the table with every name any of those columns holds.
 */
type HostToolName<H extends ToolRenamingHost> = H extends ToolRenamingHost
  ? EquivalentRow extends infer Row
    ? Row extends Record<H, infer Name>
      ? Name
      : never
    : never
  : never;

/**
 * One host's column as a lookup table: Claude tool name → that host's tool name, for every Claude
 * tool the host has an equivalent of. The result is frozen.
 *
 * @param host - The host whose column to read.
 */
export function claudeToolTableFor<H extends ToolRenamingHost>(
  host: H,
): Readonly<Record<string, HostToolName<H>>> {
  const table: Record<string, HostToolName<H>> = {};
  for (const [claudeTool, row] of Object.entries(CLAUDE_TOOL_EQUIVALENTS)) {
    const name = (row as Partial<Record<ToolRenamingHost, HostToolName<H>>>)[host];
    if (name !== undefined) table[claudeTool] = name;
  }
  return Object.freeze(table);
}
