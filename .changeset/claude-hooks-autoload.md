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
- A `hooks/` folder or `hooks/hooks.json` that is a symlink is a hard finding, since a link does not
  survive copying or installing the plugin. Hand-written `command`, `http`, `prompt` and `agent`
  handlers must carry a non-empty `command`, `url` or `prompt`, and a matcher must be a string.
- New exports: `CLAUDE_HOOKS_FILENAME`, `CLAUDE_HOOKS_SOURCES`, `serializeClaudeHooksJson` and
  `ValidateClaudePluginOptions`.
