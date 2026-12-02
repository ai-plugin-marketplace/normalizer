---
'@ai-plugin-marketplace/normalizer': minor
---

Validate Claude hooks in the auto-loaded `hooks/hooks.json`, carrying over tools PR #123.

- `validateClaudePlugin` reports a hard finding for any `hooks` field in `.claude-plugin/plugin.json`,
  for top-level keys other than `$schema`, `description` and `hooks` in `hooks/hooks.json`, for a
  `hooks/hooks.json` Claude Code cannot read, and for a leftover `hooks/claude.json`. The Claude
  desktop app leaves a plugin out of its remote (SSH) sync when the manifest names hooks.
- A new optional `isGeneratedHooksFile` option tells the validator which `hooks/hooks.json` the
  caller's build generated. Only those are checked against the hooks source schema and flagged when
  their `hooks/claude.yaml` is gone; without it, every `hooks/hooks.json` is treated as hand-written.
- `validateCursorPlugin` reports a Cursor manifest whose `hooks` field still points at
  `hooks/claude.json`.
- `serializeClaudeHooksJson` and `convertClaudeHooksYamlToJson` no longer copy the source-only
  `schemaVersion` field into the JSON, which Claude's remote sync would reject.
- A `hooks/` folder or `hooks/hooks.json` that is a symlink, a `hooks` file in place of the folder,
  or an unreadable one is a hard finding. Hand-written `command`, `http`, `prompt`, `agent` and
  `mcp_tool` handlers must carry their required fields (an `http` url must be an http(s) URL), and a
  matcher must be a string. The YAML source rejects a blank command.
- Migration hints send hooks to `hooks/claude.yaml` only when every handler is a command on an event
  it supports, and otherwise to one hand-written `hooks/hooks.json`.
- `validateClaudePlugin` describes a plugin tree at rest: it reports a `hooks/hooks.json` that
  changes while it is being read, but changes made by another process during or after validation
  are out of scope. `isGeneratedHooksFile` always receives an absolute path.
- Cursor: a case variant of `./hooks/claude.json` (for example `./Hooks/Claude.json`) is reported
  unless a regular file other than the retired one answers to that spelling.
- New exports: `CLAUDE_HOOKS_FILENAME`, `CLAUDE_HOOKS_SOURCES`, `serializeClaudeHooksJson` and
  `ValidateClaudePluginOptions`.
