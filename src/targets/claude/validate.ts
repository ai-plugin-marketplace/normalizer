/**
 * Per-target validators for the Claude Code target.
 *
 * These checks go beyond schema shape validation — they verify filesystem facts and
 * cross-file consistency within the Claude target. Schema shape errors are caught by
 * `claudePluginManifestSchema` (Stage 2); the checks here require reading the filesystem.
 *
 * Cross-target concerns (envelope-adherence, name-consistency, mcp-key-sync,
 * marketplace-registration, freshness) are out of scope for this module.
 *
 * @see docs/specs/architecture.md §10 (validation contract), §8.1 (Finding types)
 * @see docs/specs/architecture.md §10.1.5 (Claude hooks live in `hooks/hooks.json`)
 * @see docs/specs/architecture.md §12.5 (internal module shape)
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import { parse as parseYaml } from 'yaml';

import type { Finding } from '../../findings.js';
import { claudeHooksFileSchema } from '../../hooks/claude-hooks-source.js';
import { nameGrammarConformanceFindings } from '../open-plugins-conformance.js';
import { hasTraversalSegment } from '../../plugin-source.js';
import { claudeAgentFrontmatterSchema, claudePluginManifestSchema } from './schemas.js';
import { CLAUDE_HOOKS_FILENAME, CLAUDE_HOOKS_SOURCES } from './transform.js';

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Build a hard `schema-invalid` Finding scoped to the given plugin.
 */
function hardFinding(pluginName: string, message: string, hint?: string): Finding {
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

/**
 * Normalize a manifest field that can be a string path, an array of string paths,
 * or a non-path value (object/undefined). Returns only the string path entries.
 */
function normalizePathField(
  value: string | string[] | Record<string, unknown> | undefined,
): string[] {
  if (value === undefined) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  // Object value (inline hooks object, record of commands) — no paths to check
  return [];
}

// ---------------------------------------------------------------------------
// Manifest file-ref validation
// ---------------------------------------------------------------------------

/**
 * Validate that all file/directory references in `.claude-plugin/plugin.json`
 * resolve to real filesystem entries.
 *
 * Per §10.1: path refs must not contain `..` and must exist on disk.
 * Field-level invariants:
 *   - `skills`: the ref must point to a directory
 *   - `agents`: the ref must point to a `.md` file
 *   - `hooks`: the ref (if a string) must point to a `.json` file
 *   - `commands`: the ref can be a file or directory; existence is sufficient
 */
function validateManifestFileRefs(pluginDir: string, pluginName: string): Finding[] {
  const manifestPath = path.join(pluginDir, '.claude-plugin', 'plugin.json');
  if (!fs.existsSync(manifestPath)) return [];

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as unknown;
  } catch {
    return [
      hardFinding(
        pluginName,
        `.claude-plugin/plugin.json is not valid JSON`,
        `fix the JSON syntax in ${manifestPath}`,
      ),
    ];
  }

  const parseResult = claudePluginManifestSchema.safeParse(raw);
  if (!parseResult.success) {
    // Shape errors (including a missing required field, e.g. `name`) — surface a hard finding
    // here. Skip ref checking: there is no reliably-shaped manifest data to check refs against.
    const issues = parseResult.error.issues
      .map((i) => (i.path.length > 0 ? `${i.path.join('.')}: ${i.message}` : i.message))
      .join('; ');
    return [
      hardFinding(
        pluginName,
        `.claude-plugin/plugin.json failed schema validation: ${issues}`,
        'Verify the manifest fields match the claude plugin manifest schema.',
      ),
    ];
  }

  const manifest = parseResult.data;
  const findings: Finding[] = [];

  // skills: directory path(s)
  for (const ref of normalizePathField(manifest.skills)) {
    const finding = checkRef(pluginDir, pluginName, 'skills', ref, 'directory');
    if (finding !== null) findings.push(finding);
  }

  // agents: .md file path(s)
  for (const ref of normalizePathField(manifest.agents)) {
    const finding = checkRef(pluginDir, pluginName, 'agents', ref, 'md-file');
    if (finding !== null) findings.push(finding);
  }

  // commands: path string(s) — file or directory, just check existence
  for (const ref of normalizePathField(manifest.commands)) {
    const finding = checkRef(pluginDir, pluginName, 'commands', ref, 'any');
    if (finding !== null) findings.push(finding);
  }

  // hooks: not checked here. Any manifest `hooks` field is a hard finding of its own
  // (validateManifestHooksField), whose fix is removing the field, so a "generate the referenced
  // file" hint would point the author the wrong way.

  // mcpServers: a config-path string is NOT existence-checked (it names a `.mcp.json` config, not a
  // component tree), but a `..` parent-traversal in it must still be rejected hard (spec §7 item 1).
  const mcpTraversal = rejectPathTraversal(pluginName, 'mcpServers', manifest.mcpServers);
  if (mcpTraversal !== null) findings.push(mcpTraversal);

  return findings;
}

/**
 * Reject (HARD `schema-invalid`) a `..` parent-traversal segment in a string config-path field that
 * is not covered by {@link checkRef}'s existence-based validation (e.g. `mcpServers`). Returns
 * `null` for non-string values (inline records) and traversal-free paths.
 */
function rejectPathTraversal(pluginName: string, field: string, value: unknown): Finding | null {
  if (typeof value === 'string' && hasTraversalSegment(value)) {
    return hardFinding(
      pluginName,
      `.claude-plugin/plugin.json ${field} path must not contain "..": ${value}`,
      `remove parent-directory traversal segments from the path`,
    );
  }
  return null;
}

type RefKind = 'directory' | 'md-file' | 'json-file' | 'any';

function checkRef(
  pluginDir: string,
  pluginName: string,
  field: string,
  ref: string,
  kind: RefKind,
): Finding | null {
  // Schema already enforces `./` prefix and `.md`/`.json` suffixes, but we
  // re-check gracefully so the validator is robust against schema bypass.
  if (!ref.startsWith('./')) {
    return hardFinding(
      pluginName,
      `.claude-plugin/plugin.json ${field} path must start with "./": ${ref}`,
      `change the path to start with "./"`,
    );
  }

  if (hasTraversalSegment(ref)) {
    return hardFinding(
      pluginName,
      `.claude-plugin/plugin.json ${field} path must not contain "..": ${ref}`,
      `remove parent-directory traversal segments from the path`,
    );
  }

  const normalized = ref.slice(2); // strip leading "./"
  const resolved = path.join(pluginDir, normalized);

  if (!fs.existsSync(resolved)) {
    const hint = buildMissingHint(pluginName, field, ref);
    return hardFinding(
      pluginName,
      `.claude-plugin/plugin.json ${field} references non-existent path: ${ref}`,
      hint,
    );
  }

  const stat = fs.statSync(resolved);

  if (kind === 'directory' && !stat.isDirectory()) {
    return hardFinding(
      pluginName,
      `.claude-plugin/plugin.json ${field} path must be a directory, but is a file: ${ref}`,
      `create a directory at ${ref} or remove the reference from plugin.json`,
    );
  }

  if (kind === 'md-file') {
    if (!stat.isFile()) {
      return hardFinding(
        pluginName,
        `.claude-plugin/plugin.json ${field} path must be a .md file: ${ref}`,
        `create an agent .md file at ${ref}`,
      );
    }
    if (!ref.endsWith('.md')) {
      return hardFinding(
        pluginName,
        `.claude-plugin/plugin.json ${field} path must end with ".md": ${ref}`,
        `rename the file to end with ".md"`,
      );
    }
  }

  if (kind === 'json-file') {
    if (!stat.isFile()) {
      return hardFinding(
        pluginName,
        `.claude-plugin/plugin.json ${field} path must be a .json file: ${ref}`,
        `create the hooks JSON file at ${ref}`,
      );
    }
    if (!ref.endsWith('.json')) {
      return hardFinding(
        pluginName,
        `.claude-plugin/plugin.json ${field} path must end with ".json": ${ref}`,
        `rename the file to end with ".json"`,
      );
    }
  }

  return null;
}

function buildMissingHint(pluginName: string, field: string, ref: string): string {
  const relPath = ref.slice(2); // strip "./"
  if (field === 'agents') {
    return `create plugins/${pluginName}/${relPath} or remove the reference from plugin.json`;
  }
  if (field === 'skills') {
    return `create a directory at plugins/${pluginName}/${relPath} or remove the reference from plugin.json`;
  }
  if (field === 'hooks') {
    return `run \`aipm build\` to generate the hooks JSON, or remove the reference from plugin.json`;
  }
  return `create plugins/${pluginName}/${relPath} or remove the reference from plugin.json`;
}

// ---------------------------------------------------------------------------
// Agent frontmatter validation
// ---------------------------------------------------------------------------

/**
 * Validate YAML frontmatter of all `.md` files directly under `agents/` (one level deep).
 * Each file must have a frontmatter block and it must satisfy `claudeAgentFrontmatterSchema`.
 */
function validateAgentFrontmatter(pluginDir: string, pluginName: string): Finding[] {
  const agentsDir = path.join(pluginDir, 'agents');
  if (!fs.existsSync(agentsDir)) return [];

  const entries = fs.readdirSync(agentsDir, { withFileTypes: true });
  const findings: Finding[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;

    const agentPath = path.join(agentsDir, entry.name);
    const relPath = `agents/${entry.name}`;
    const content = fs.readFileSync(agentPath, 'utf-8');

    // Require a frontmatter block: must start with "---\n" and have a closing "---"
    const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/m.exec(content);
    if (fmMatch === null) {
      findings.push(
        hardFinding(
          pluginName,
          `${relPath}: agent .md has no frontmatter block`,
          `add a YAML frontmatter block between --- markers at the top of ${relPath}`,
        ),
      );
      continue;
    }

    const frontmatterYaml = fmMatch[1] ?? '';
    let parsed: unknown;
    try {
      parsed = parseYaml(frontmatterYaml);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      findings.push(
        hardFinding(
          pluginName,
          `${relPath}: frontmatter YAML parse error: ${msg}`,
          `fix the YAML syntax in the frontmatter of ${relPath}`,
        ),
      );
      continue;
    }

    const result = claudeAgentFrontmatterSchema.safeParse(parsed);
    if (!result.success) {
      const issues = result.error.issues
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ');
      findings.push(
        hardFinding(
          pluginName,
          `${relPath}: frontmatter does not match schema — ${issues}`,
          `ensure ${relPath} frontmatter includes required fields: name, description`,
        ),
      );
    }
  }

  return findings;
}

// ---------------------------------------------------------------------------
// Hooks file validation
// ---------------------------------------------------------------------------

/** Plugin-relative POSIX path of the hooks file Claude Code loads on its own. */
const CLAUDE_HOOKS_PATH = `hooks/${CLAUDE_HOOKS_FILENAME}`;

/**
 * Plugin-relative POSIX path of the retired Claude hooks artifact. Earlier toolkit versions wrote
 * Claude's hooks here and wired them in through the manifest `hooks` field.
 */
const RETIRED_CLAUDE_HOOKS_PATH = 'hooks/claude.json';

/**
 * Top-level keys a Claude `hooks/hooks.json` may carry. The Claude desktop app leaves the whole
 * `hooks/` folder out of its remote (SSH) plugin sync when the file has any other key, so a plugin
 * that works locally would silently lose its hooks on remote hosts.
 */
const CLAUDE_HOOKS_FILE_KEYS: ReadonlySet<string> = new Set(['$schema', 'description', 'hooks']);

/**
 * Options for {@link validateClaudePlugin}.
 *
 * @public
 */
export interface ValidateClaudePluginOptions {
  /**
   * Whether the `hooks/hooks.json` at the given absolute path was generated by the caller's build,
   * for example because a marker file the build wrote sits beside it. A generated file is also
   * checked against the hooks source schema, and flagged when its hooks source is gone. When
   * omitted, every `hooks/hooks.json` is treated as hand-written.
   */
  readonly isGeneratedHooksFile?: (hooksPath: string) => boolean;
}

/** Whether `absPath` is a regular file (not missing, a directory, or another kind of entry). */
function isRegularFile(absPath: string): boolean {
  try {
    return fs.statSync(absPath).isFile();
  } catch {
    return false; // missing, a non-folder parent, or a symlink loop
  }
}

/**
 * What sits at `hooks/hooks.json`, classified once so every check sees the same answer. The file's
 * text is read before the caller's `isGeneratedHooksFile` predicate runs, and the predicate only
 * ever sees a regular file inside the plugin.
 */
type HooksFileState =
  | { readonly kind: 'absent' }
  | { readonly kind: 'invalid'; readonly finding: Finding }
  | { readonly kind: 'file'; readonly text: string; readonly generated: boolean };

/** Result of looking at a filesystem entry without following a final symlink. */
type Probe =
  | { readonly kind: 'absent' }
  | { readonly kind: 'error'; readonly code: string }
  | { readonly kind: 'entry'; readonly stat: fs.Stats };

/** `fs.lstatSync`, reporting a missing entry (or a parent that is not a folder) as absent. */
function probe(absPath: string): Probe {
  try {
    return { kind: 'entry', stat: fs.lstatSync(absPath) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'EUNKNOWN';
    return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'absent' } : { kind: 'error', code };
  }
}

/** Whether two stats name the same filesystem object. */
function sameEntry(a: fs.Stats, b: fs.Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

/**
 * Read a regular file without following a symlink at its final component, and return its text
 * with the stat of what was actually opened. (Windows has no `O_NOFOLLOW`; there the `undefined`
 * flag ORs to 0 and the caller's `lstat` checks stand alone.)
 */
function readFileNoFollow(
  absPath: string,
): { readonly text: string; readonly stat: fs.Stats } | { readonly error: string } {
  let fd: number;
  try {
    // O_NONBLOCK keeps a FIFO swapped in after the lstat from blocking the open; fstat rejects it.
    fd = fs.openSync(
      absPath,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
  } catch (error) {
    return { error: (error as NodeJS.ErrnoException).code ?? 'EUNKNOWN' };
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { error: 'not a regular file' };
    return { text: fs.readFileSync(fd, 'utf-8'), stat };
  } catch (error) {
    return { error: (error as NodeJS.ErrnoException).code ?? 'EUNKNOWN' };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Classify `hooks/hooks.json`. Neither `hooks/` nor `hooks/hooks.json` may be a symlink: a link
 * resolves differently once the plugin is copied, packed or installed (an absolute link breaks
 * when the plugin moves, and a link through a folder outside the plugin is not carried at all), so
 * whatever it points at now says nothing about what the published plugin holds.
 *
 * After reading, both entries are looked at again and must still be the folder and file that were
 * checked, unmodified, so a swap or rewrite during validation is reported rather than validated
 * from stale bytes. Like any check of files on disk, the result describes the plugin as it was
 * when read: a change made after validation returns is out of scope (validate again before
 * publishing).
 */
function classifyHooksFile(
  pluginDir: string,
  pluginName: string,
  isGenerated: (hooksPath: string) => boolean,
): HooksFileState {
  const invalid = (message: string, hint: string): HooksFileState => ({
    kind: 'invalid',
    finding: hardFinding(pluginName, message, hint),
  });
  const symlinkFinding = (entry: string): HooksFileState =>
    invalid(
      `${entry} is a symlink, which does not survive copying or installing the plugin, so Claude Code may load different hooks than the ones validated here`,
      `replace ${entry} with the real ${entry === 'hooks' ? 'folder' : 'file'}`,
    );
  const unreadable = (entry: string, code: string): HooksFileState =>
    invalid(`${entry} could not be read (${code})`, `make ${entry} readable, or remove it`);

  const hooksDir = path.join(pluginDir, 'hooks');
  const dir = probe(hooksDir);
  if (dir.kind === 'absent') return { kind: 'absent' };
  if (dir.kind === 'error') return unreadable('hooks', dir.code);
  if (dir.stat.isSymbolicLink()) return symlinkFinding('hooks');
  if (!dir.stat.isDirectory()) {
    return invalid(
      'hooks is a file, not a folder, so Claude Code finds no hooks/hooks.json in it',
      'remove the hooks file, or replace it with a hooks/ folder',
    );
  }

  const hooksPath = path.join(hooksDir, CLAUDE_HOOKS_FILENAME);
  const file = probe(hooksPath);
  if (file.kind === 'absent') return { kind: 'absent' };
  if (file.kind === 'error') return unreadable(CLAUDE_HOOKS_PATH, file.code);
  if (file.stat.isSymbolicLink()) return symlinkFinding(CLAUDE_HOOKS_PATH);
  if (!file.stat.isFile()) {
    return invalid(
      `${CLAUDE_HOOKS_PATH} is not a regular file`,
      `replace ${CLAUDE_HOOKS_PATH} with a JSON file, or remove it`,
    );
  }
  const read = readFileNoFollow(hooksPath);
  if ('error' in read) return unreadable(CLAUDE_HOOKS_PATH, read.error);

  // Both entries must still be the ones checked, and the file must not have been modified, so a
  // change made before this point is reported rather than validated from stale bytes.
  const dirAfter = probe(hooksDir);
  const fileAfter = probe(hooksPath);
  if (
    dirAfter.kind !== 'entry' ||
    !sameEntry(dirAfter.stat, dir.stat) ||
    fileAfter.kind !== 'entry' ||
    !sameEntry(fileAfter.stat, file.stat) ||
    fileAfter.stat.mtimeMs !== file.stat.mtimeMs ||
    fileAfter.stat.size !== file.stat.size ||
    !sameEntry(read.stat, file.stat)
  ) {
    return invalid(
      `${CLAUDE_HOOKS_PATH} changed while it was being validated`,
      'run validation again once nothing else is writing to the plugin',
    );
  }
  return { kind: 'file', text: read.text, generated: isGenerated(hooksPath) };
}

/**
 * The non-empty string fields each known Claude Code handler type needs, by type. Other types are
 * left to the host.
 *
 * @see https://code.claude.com/docs/en/hooks
 */
const REQUIRED_HANDLER_FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  ['command', ['command']],
  ['http', ['url']],
  ['prompt', ['prompt']],
  ['agent', ['prompt']],
  ['mcp_tool', ['server', 'tool']],
]);

/** Whether `value` is an absolute http(s) URL. */
function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * How to move hooks out of a retired location. The YAML source models only command handlers on a
 * few events, and a build refuses a hand-written `hooks/hooks.json` beside a `hooks/claude.yaml`,
 * so a plugin's Claude hooks go entirely one way or the other.
 */
const HOOKS_MIGRATION_HINT = `if every handler is a plain command (type and command only, no timeout or other options) on PreToolUse, PostToolUse, Stop or UserPromptSubmit, move them to hooks/claude.yaml and run \`aipm build\`, which writes ${CLAUDE_HOOKS_PATH} (and hooks/cursor.json for a Cursor target); otherwise put all of the plugin's Claude hooks in one hand-written ${CLAUDE_HOOKS_PATH}, and delete hooks/claude.yaml, hooks/claude.yml and ${CLAUDE_HOOKS_PATH}.generated so no build source or generated marker claims it`;

/**
 * If `hooks/hooks.json` exists, validate it parses as JSON and carries only the keys Claude hosts
 * accept. Missing file → no finding (the file is optional).
 *
 * Claude Code auto-loads this file whoever wrote it, so the JSON and key checks apply to a
 * hand-written one too, along with the object shape Claude Code reads. Only a file the caller
 * reports as generated is checked against `claudeHooksFileSchema`: that schema is the YAML
 * compiler's source contract, which is narrower than the events and handler forms Claude Code
 * accepts in a hand-written file.
 */
function validateHooksFile(pluginName: string, state: HooksFileState): Finding[] {
  if (state.kind === 'absent') return [];
  if (state.kind === 'invalid') return [state.finding];

  let raw: unknown;
  try {
    raw = JSON.parse(state.text) as unknown;
  } catch {
    return [
      hardFinding(
        pluginName,
        `${CLAUDE_HOOKS_PATH} is not valid JSON`,
        `fix the JSON syntax in ${CLAUDE_HOOKS_PATH} or regenerate it with \`aipm build\``,
      ),
    ];
  }

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return [
      hardFinding(
        pluginName,
        `${CLAUDE_HOOKS_PATH} must be a JSON object with a hooks field`,
        `wrap the hooks in { "hooks": { ... } } or regenerate ${CLAUDE_HOOKS_PATH} with \`aipm build\``,
      ),
    ];
  }
  const extra = Object.keys(raw).filter((k) => !CLAUDE_HOOKS_FILE_KEYS.has(k));
  if (extra.length > 0) {
    return [
      hardFinding(
        pluginName,
        `${CLAUDE_HOOKS_PATH} has top-level key(s) ${extra.join(', ')}: the Claude desktop app drops hooks from its remote plugin sync unless the file has only $schema, description and hooks`,
        `remove ${extra.join(', ')} from ${CLAUDE_HOOKS_PATH}, or regenerate it with \`aipm build\` (generated files keep their marker in ${CLAUDE_HOOKS_PATH}.generated)`,
      ),
    ];
  }
  // Claude Code reads `hooks` as an object mapping each event to an array of matcher groups, each
  // an object with a `hooks` array of handlers. Event names and unknown handler types are left to
  // the host.
  const hooks = (raw as Record<string, unknown>)['hooks'];
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);
  // Every handler names its `type`; a known type also needs its own field (a command's
  // `command`, an http handler's `url`, a prompt handler's `prompt`).
  const isHandler = (h: unknown): boolean => {
    if (!isObject(h) || typeof h['type'] !== 'string') return false;
    const required = REQUIRED_HANDLER_FIELDS.get(h['type']) ?? [];
    const filled = required.every((field) => {
      const value = h[field];
      return typeof value === 'string' && value.trim() !== '';
    });
    return filled && (h['type'] !== 'http' || isHttpUrl(String(h['url'])));
  };
  // A matcher, when present, is the tool-name pattern string Claude Code matches against.
  const isMatcherGroup = (g: unknown): boolean =>
    isObject(g) &&
    (g['matcher'] === undefined || typeof g['matcher'] === 'string') &&
    Array.isArray(g['hooks']) &&
    g['hooks'].every(isHandler);
  const badEvents = isObject(hooks)
    ? Object.entries(hooks)
        .filter(([, groups]) => !Array.isArray(groups) || !groups.every(isMatcherGroup))
        .map(([event]) => event)
    : undefined;
  if (badEvents === undefined || badEvents.length > 0) {
    return [
      hardFinding(
        pluginName,
        badEvents === undefined
          ? `${CLAUDE_HOOKS_PATH} has no hooks object`
          : `${CLAUDE_HOOKS_PATH} event(s) ${badEvents.join(', ')} must each hold an array of matcher groups, each with an optional string matcher and a hooks array of handlers that have a type and that type's required fields (command for command handlers, an http(s) url for http, prompt for prompt and agent, server and tool for mcp_tool)`,
        `give ${CLAUDE_HOOKS_PATH} the shape { "hooks": { "<Event>": [ { "hooks": [ { "type": "command", "command": "..." } ] } ] } }, or regenerate it with \`aipm build\``,
      ),
    ];
  }
  // `description` is accepted by Claude hosts but is not part of the hooks schema proper.
  const { description: _description, $schema: _schema, ...rest } = raw as Record<string, unknown>;

  if (!state.generated) return [];

  const result = claudeHooksFileSchema.safeParse(rest);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    return [
      hardFinding(
        pluginName,
        `${CLAUDE_HOOKS_PATH} does not match the hooks schema — ${issues}`,
        `check that hooks use only known event names (PreToolUse, PostToolUse, Stop, UserPromptSubmit) and regenerate with \`aipm build\``,
      ),
    ];
  }

  return [];
}

/**
 * Flag a generated `hooks/hooks.json` whose source `hooks/claude.yaml` is gone. Claude Code would
 * keep loading hooks the author deleted, and freshness cannot see it because no source produces
 * the file any more.
 */
function validateOrphanedHooksFile(
  pluginDir: string,
  pluginName: string,
  state: HooksFileState,
): Finding[] {
  if (state.kind !== 'file' || !state.generated) return [];
  // A symlinked source is not counted: what it points at may not ship with the plugin.
  const hasSource = CLAUDE_HOOKS_SOURCES.some((source) => {
    const entry = probe(path.join(pluginDir, ...source.split('/')));
    return entry.kind === 'entry' && entry.stat.isFile();
  });
  if (hasSource) return [];
  return [
    hardFinding(
      pluginName,
      `${CLAUDE_HOOKS_PATH} was generated from hooks/claude.yaml, which no longer exists as a file in the plugin, so Claude Code still loads the deleted hooks`,
      `restore hooks/claude.yaml and run \`aipm build\`; if these hooks are no longer wanted, delete ${CLAUDE_HOOKS_PATH} and ${CLAUDE_HOOKS_PATH}.generated`,
    ),
  ];
}

/**
 * Flag a leftover `hooks/claude.json` from an earlier toolkit version. Nothing loads it any more,
 * so keeping it only invites a manifest reference that would break remote sync.
 */
function validateRetiredHooksFile(pluginDir: string, pluginName: string): Finding[] {
  if (!isRegularFile(path.join(pluginDir, ...RETIRED_CLAUDE_HOOKS_PATH.split('/')))) return [];
  return [
    hardFinding(
      pluginName,
      `${RETIRED_CLAUDE_HOOKS_PATH} is no longer generated or loaded; Claude's hooks now live in ${CLAUDE_HOOKS_PATH}`,
      `move its hooks out: ${HOOKS_MIGRATION_HINT}. Point a Codex manifest that names ${RETIRED_CLAUDE_HOOKS_PATH} at ./${CLAUDE_HOOKS_PATH}. A Cursor manifest that names it should point at ./hooks/cursor.json when hooks/claude.yaml or hooks/claude.yml exists; with hand-written hooks the build writes no Cursor hooks file, so remove Cursor's hooks field or point it at a Cursor hooks file you maintain. Then delete ${RETIRED_CLAUDE_HOOKS_PATH}`,
    ),
  ];
}

// ---------------------------------------------------------------------------
// Manifest hooks field validation
// ---------------------------------------------------------------------------

/**
 * Reject any `hooks` field in `.claude-plugin/plugin.json`, whether a path, an array of paths, or
 * an inline object (including one under `experimental`).
 *
 * Two host behaviors make the field wrong for toolkit plugins:
 *
 * - Claude Code auto-loads `hooks/hooks.json`, and naming that file in the manifest is a duplicate
 *   registration that makes it refuse the plugin ("Duplicate hooks file detected").
 * - The Claude desktop app refuses to sync a plugin to remote (SSH) hosts when its manifest has a
 *   `hooks` field at all ("refusing plugin that relocates hooks via manifest"), so the plugin is
 *   missing from every remote session.
 *
 * Reads the manifest JSON directly rather than the schema-parsed value so an array-valued or
 * inline `hooks` field, legal in Claude Code but not modeled by `claudePluginManifestSchema`, is
 * still caught.
 *
 * @see https://code.claude.com/docs/en/plugins-reference
 */
function validateManifestHooksField(pluginDir: string, pluginName: string): Finding[] {
  const manifestPath = path.join(pluginDir, '.claude-plugin', 'plugin.json');
  if (!fs.existsSync(manifestPath)) return [];

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as unknown;
  } catch {
    // Malformed JSON is reported by validateManifestFileRefs.
    return [];
  }

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return [];
  const manifest = raw as Record<string, unknown>;
  const experimental = manifest['experimental'];
  const inExperimental =
    typeof experimental === 'object' &&
    experimental !== null &&
    !Array.isArray(experimental) &&
    'hooks' in experimental;
  if (!('hooks' in manifest) && !inExperimental) return [];

  const field = inExperimental && !('hooks' in manifest) ? 'experimental.hooks' : 'hooks';
  return [
    hardFinding(
      pluginName,
      `.claude-plugin/plugin.json has a ${field} field: Claude Code loads ${CLAUDE_HOOKS_PATH} on its own, and the Claude desktop app will not sync a plugin whose manifest names hooks to remote (SSH) hosts`,
      `remove the ${field} field from .claude-plugin/plugin.json and move the hooks it names: ${HOOKS_MIGRATION_HINT}`,
    ),
  ];
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Run all Claude-specific validators against a plugin directory.
 *
 * `pluginDir` is the absolute path to a `plugins/<name>/` directory.
 * Returns zero or more Findings. Callers combine these with other targets'
 * findings and the cross-target findings in the pipeline validator.
 *
 * All findings emitted here use `plugin: path.basename(pluginDir)`.
 *
 * The result describes the plugin tree at rest, as an author ships it. A tree that another process
 * changes while validation runs is out of scope: obvious changes to `hooks/hooks.json` are reported
 * as such, but no guarantee holds for edits made during or after the check. Validate again once
 * the tree stops changing.
 *
 * @public
 */
export function validateClaudePlugin(
  pluginDir: string,
  options: ValidateClaudePluginOptions = {},
): Finding[] {
  // Resolve so the isGeneratedHooksFile predicate is handed the absolute path it is promised.
  pluginDir = path.resolve(pluginDir);
  const pluginName = path.basename(pluginDir);
  const hooksFile = classifyHooksFile(
    pluginDir,
    pluginName,
    options.isGeneratedHooksFile ?? (() => false),
  );

  return [
    ...validateManifestFileRefs(pluginDir, pluginName),
    ...validateAgentFrontmatter(pluginDir, pluginName),
    ...validateHooksFile(pluginName, hooksFile),
    ...validateRetiredHooksFile(pluginDir, pluginName),
    ...validateOrphanedHooksFile(pluginDir, pluginName, hooksFile),
    ...validateManifestHooksField(pluginDir, pluginName),
    ...validateOpenPluginsConformance(pluginDir, pluginName),
  ];
}

/**
 * Soft name-grammar portability advisories for native-valid manifests. Agent Plugins 1.0.0 §5.5
 * imposes a stricter name grammar; a mismatch does not invalidate the native plugin. Manifest
 * failures already have native diagnostics, so they do not receive an additional advisory.
 */
function validateOpenPluginsConformance(pluginDir: string, pluginName: string): Finding[] {
  const vendorDir = '.claude-plugin';
  const findings: Finding[] = [];

  const manifestPath = path.join(pluginDir, vendorDir, 'plugin.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      const parsed = claudePluginManifestSchema.safeParse(raw);
      if (parsed.success) {
        findings.push(
          ...nameGrammarConformanceFindings(
            pluginName,
            `${vendorDir}/plugin.json`,
            parsed.data.name,
          ),
        );
      }
    } catch {
      // Malformed JSON is reported by the hard validators; no advisory here.
    }
  }

  return findings;
}
