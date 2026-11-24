---
'@ai-plugin-marketplace/normalizer': patch
---

Accept every server shape Kiro documents in a Kiro `mcp.json`. The Kiro validator previously required `command` on every server and reported a `schema-invalid` finding for remote servers and for documented options. A server entry is now either a local server (`command`, `args`, `env`) or a remote server (`url`, `headers`, `env`, `oauth`, `oauthScopes`), and both accept `disabled`, `autoApprove`, `disabledTools`, `timeout` and `timeoutMs`. Keys Kiro does not document, and entries with both or neither of `command` and `url`, are still rejected.
