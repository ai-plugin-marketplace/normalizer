---
'@ai-plugin-marketplace/normalizer': minor
---

Align the `open-plugins` target's validation and scaffolding with Agent Plugins 1.0.0. Move manifests from `.plugin/plugin.json` to root `plugin.json` and add the required `$schema` value `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`. New scaffolds emit this identifier instead of `schemaVersion`.

Remove component-path declarations and place portable components at `skills/` and `mcp.json`. Unknown manifest fields, including former path fields and `logo`, now produce warnings and are ignored. Metadata accepts non-semver versions and authors without names; client-specific data belongs under `extensions`. Metadata-directory isolation advisories are removed from native targets.

MCP configuration is validated locally against the 1.0.0 transport shapes and static path, endpoint, and header requirements. Invalid MCP configuration or individual servers produce warnings so other components remain usable. Invalid core manifest fields still prevent component discovery.
