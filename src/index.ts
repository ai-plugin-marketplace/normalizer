/**
 * `@ai-plugin-marketplace/normalizer` — host normalization for AI coding-assistant content.
 *
 * This package knows what each agent host accepts and how to carry one authored source to each
 * host's native form: per-host schemas and validators, the hook transforms that turn
 * `hooks/claude.yaml` into each host's hooks file, the runtime adapters those generated hooks
 * call (the hook payload adapter and the Cursor controller shim), per-host manifest scaffolds,
 * and the single-artifact bundlers for hosts that install one extension per repository.
 *
 * It operates on a plugin's own content: a plugin directory, a hooks file, a manifest. It knows
 * nothing about where plugins live in a repository, how they are discovered, or how a
 * marketplace registry lists them; that structure belongs to the tooling built on top of it.
 *
 * Only the exports listed here are part of the public contract, and the package root is the only
 * public import path.
 *
 * @packageDocumentation
 */

export type { Finding, FindingCode } from './findings.js';

// Outcome reporting: how each authored feature was carried to each targeted host.
export { FIDELITY_OUTCOMES } from './outcome.js';
export type { FidelityOutcome, Implementation } from './outcome.js';
export type { FeatureOutcome } from './outcome-report.js';

// Skills: the author's declaration of who may invoke a skill.
export type {
  SkillAudience,
  SkillAudienceDeclaration,
  SkillAudienceFallback,
} from './skills/audience.js';

// Host projection: the entry point that carries a plugin's authored features to each targeted
// host and reports the outcome of each.
export { hostForTarget } from './build-targets.js';
export type { HostTarget } from './build-targets.js';
export { projectPluginForHosts } from './host-projection.js';
export type { HostProjection, PluginProjection, PluginProjectionInput } from './host-projection.js';
export type { HostFileChange } from './host-file-change.js';

// MCP servers: one host-neutral form, read from and written to each host's own.
export { readMcpServers, writeMcpServers } from './mcp/convert.js';
export type { McpReadInput, McpReadResult, McpWriteInput, McpWriteResult } from './mcp/convert.js';
export type {
  McpHost,
  McpLocation,
  McpRemoteServer,
  McpServerCommon,
  McpServerDeclaration,
  McpStdioServer,
  McpText,
  McpTextPart,
} from './mcp/model.js';

// Hook payload adapter: the generated script that presents every host's hook payload to a
// handler in one shape.
export {
  PAYLOAD_ADAPTER_CONTRACT_VERSION,
  PAYLOAD_ADAPTER_FILENAME,
  PAYLOAD_ADAPTER_SOURCE,
} from './hooks/payload-adapter.js';

// Claude: the authoring dialect for hooks, and a host in its own right.
export {
  claudeHookEventSchema,
  claudeHooksFileSchema,
  parseClaudeHooksYaml,
} from './hooks/claude-hooks-source.js';
export type { ClaudeHooksFile } from './hooks/claude-hooks-source.js';
export {
  CLAUDE_HOOKS_FILENAME,
  CLAUDE_HOOKS_SOURCES,
  convertClaudeHooksYamlToJson,
  serializeClaudeHooksJson,
} from './targets/claude/transform.js';
export { validateClaudePlugin } from './targets/claude/validate.js';
export type { ValidateClaudePluginOptions } from './targets/claude/validate.js';
export { scaffoldClaudeFiles } from './targets/claude/scaffold.js';

// Codex
export { validateCodexPlugin } from './targets/codex/validate.js';
export { scaffoldCodexFiles } from './targets/codex/scaffold.js';

// Cursor
export {
  convertClaudeHooksYamlToCursorJson,
  cursorDocHasGatingHook,
} from './targets/cursor/transform.js';
export { CURSOR_SHIM_FILENAME, CURSOR_SHIM_RUNNER_SOURCE } from './targets/cursor/shim-runner.js';
export { validateCursorPlugin } from './targets/cursor/validate.js';
export { scaffoldCursorFiles } from './targets/cursor/scaffold.js';

// Gemini
export { convertClaudeHooksYamlToGeminiJson } from './targets/gemini/transform.js';
export { bundleGeminiPlugin } from './targets/gemini/bundle.js';
export type { BundleGeminiPluginResult } from './targets/gemini/bundle.js';
export { validateGeminiPlugin } from './targets/gemini/validate.js';
export { scaffoldGeminiFiles } from './targets/gemini/scaffold.js';

// Kiro
export { bundleKiroPlugin } from './targets/kiro/bundle.js';
export type { BundleKiroPluginResult } from './targets/kiro/bundle.js';
export { validateKiroPlugin } from './targets/kiro/validate.js';
export { scaffoldKiroFiles } from './targets/kiro/scaffold.js';

// Open Plugins
export { validateOpenPluginsPlugin } from './targets/open-plugins/validate.js';
export { scaffoldOpenPluginsFiles } from './targets/open-plugins/scaffold.js';

// Vercel Skills
export { validateVercelPlugin } from './targets/vercel/validate.js';
export { scaffoldVercelFiles } from './targets/vercel/scaffold.js';

// Shared scaffold contract
export { INITIAL_PLUGIN_VERSION } from './targets/scaffold-kit.js';
export type { ScaffoldedFile, TargetScaffoldOptions } from './targets/scaffold-kit.js';
