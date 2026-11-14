---
'@ai-plugin-marketplace/normalizer': minor
---

Align the `open-plugins` target's validation and scaffolding with Agent Plugins 1.0.0. Move manifests from `.plugin/plugin.json` to root `plugin.json` and add the required `$schema` value `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`. New scaffolds emit this identifier instead of `schemaVersion`.

Remove component-path declarations and place portable components at `skills/` and `mcp.json`. Unknown manifest fields, including former path fields and `logo`, now produce warnings and are ignored. Metadata accepts non-semver versions and authors without names; client-specific data belongs under `extensions`. Metadata-directory isolation advisories are removed from native targets.

When migrating MCP configuration, create root `mcp.json` with its own `$schema` value `https://agent-plugins.org/schemas/1.0.0/mcp.schema.json` (different from the manifest identifier) and a `mcpServers` object. Each server must explicitly select `type: "stdio"`, `"streamable-http"`, or `"sse"`. Convert legacy inline or implicit-transport configuration to the corresponding closed transport shape and remove fields belonging to other variants. A minimal stdio configuration is:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "local": {
      "type": "stdio",
      "command": "node"
    }
  }
}
```

MCP configuration is validated locally against the 1.0.0 transport shapes and static path, endpoint, and header requirements. Invalid MCP configuration or individual servers produce warnings so other components remain usable. Invalid core manifest fields still prevent component discovery.
