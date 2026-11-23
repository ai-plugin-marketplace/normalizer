---
'@ai-plugin-marketplace/normalizer': minor
---

Add `projectPluginForHosts`, the entry point that carries a plugin's skill audience declarations to each targeted host.

- `projectPluginForHosts({ pluginDir, targets, plugin? })` (beta) reads a plugin's `skills/<name>/SKILL.md` files and returns, for each targeted host, the file changes that produce that host's form, one `FeatureOutcome` per skill, and the findings behind any loss. It writes nothing. The result types are `PluginProjection`, `HostProjection` and `HostFileChange`; the input types are `PluginProjectionInput` and `HostTarget`.
- The `audience` and `audience-fallback` frontmatter keys are removed from every host's output.
- Claude Code: a user-only skill gets `disable-model-invocation: true`, an agent-only skill gets `user-invocable: false`.
- Codex: a user-only skill gets a generated `agents/openai.yaml` with `policy.allow_implicit_invocation: false` (an existing file keeps its other content). An agent-only skill is left out with a warning, or, with `audience-fallback: widen`, kept as `agent-only-<name>` with its directory renamed. The build fails for Codex when the prefixed name is not a valid skill name, is longer than 64 characters, or is already the name of another skill there.
- Cursor, Gemini CLI, Kiro, Open Plugins and Vercel Skills: only the two source keys are removed, and no outcome is reported.
- `FindingCode` gains `skill-audience-omitted`, `skill-audience-widened`, `skill-audience-reduced` and `skill-audience-prefix-invalid`. A consumer that switches exhaustively over `FindingCode` needs to handle them.
