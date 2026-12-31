---
'@ai-plugin-marketplace/normalizer': minor
---

Add `readMcpServers` and `writeMcpServers` (beta), which convert MCP servers, of a plugin or of a user's or project's configuration, between Claude Code, Codex and one host-neutral form, and report what each host cannot carry. `FindingCode` gains five `mcp-*` codes, so a consumer that lists the codes in a type of its own needs to add them. Nothing that existed before changes its output: `projectPluginForHosts` does not touch MCP files.
