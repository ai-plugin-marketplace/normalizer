---
'@ai-plugin-marketplace/normalizer': patch
---

The Claude Code, Codex and Cursor plugin manifest schemas now share one definition of their common fields, so they cannot drift apart by accident. Cursor manifests now get the same error messages as the other hosts for a malformed `name` or `version`, and they accept a `hooks` path whose file name is just `.json` (`./.json`), as Claude Code and Codex already do. Unused internal MCP config, Gemini agent frontmatter and legacy marketplace schemas were removed.
