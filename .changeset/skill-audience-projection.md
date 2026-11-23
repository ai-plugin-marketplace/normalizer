---
'@ai-plugin-marketplace/normalizer': minor
---

Add `projectPluginForHosts`, the entry point that carries a plugin's skill audience declarations to each targeted host.

- `projectPluginForHosts({ pluginDir, targets, plugin? })` (beta) reads a plugin's `skills/<name>/SKILL.md` files and returns, for each targeted host, the file changes that produce that host's form, one `FeatureOutcome` per skill, and the findings behind any loss. It writes nothing. The result types are `PluginProjection`, `HostProjection` and `HostFileChange`; the input types are `PluginProjectionInput` and `HostTarget`.
- The `audience` and `audience-fallback` frontmatter keys are removed from every host's output.
- Claude Code: a user-only skill gets `disable-model-invocation: true`, an agent-only skill gets `user-invocable: false`.
- Codex: a user-only skill gets a generated `agents/openai.yaml` with `policy.allow_implicit_invocation: false` (an existing file keeps its other content). An agent-only skill is left out with a warning, or, with `audience-fallback: widen`, kept as `agent-only-<name>` with its directory renamed. The build fails for Codex when the prefixed name is not a valid skill name, is longer than 64 characters, or is already taken by something else under Codex's `skills/` (compared without regard to letter case).
- Cursor, Gemini CLI, Kiro, Open Plugins and Vercel Skills: only the two source keys are removed, and no outcome is reported. A skill restricted to the user or to the agent is still emitted there for both, with a warning naming the skill and the target.
- Only `skills/<name>/SKILL.md` is read as a skill; `<name>` may be a link that resolves inside the plugin. A skill that cannot be read safely, two entries under `skills/` that are one directory, and two skills with the same name are `hard` findings. A `SKILL.md` elsewhere that states an audience is a `hard` finding where a host loads it as a skill (the plugin's root, deeper under `skills/`, a directory a manifest's `skills` field names) and a warning elsewhere. A plugin directory that does not exist is an error.
- `HostFileChange` is an ordered list of `write`, `remove` and `move` changes; a `write` may carry a file `mode`. Further kinds and fields may be added while the type is beta, and a consumer must reject a kind it does not know.
- `HostProjection.host` gives the unified model's name for a target's host (`claude-code`, `codex`), which is the `host` of its outcomes.
- `FindingCode` gains `skill-audience-omitted`, `skill-audience-widened`, `skill-audience-reduced`, `skill-audience-unenforced`, `skill-audience-conflict`, `skill-audience-prefix-invalid`, `skill-name-duplicate`, `skill-location-unsupported` and `source-unreadable`. A consumer that switches exhaustively over `FindingCode` needs to handle them.

Known limitations:

- Only the declared audience is projected. Host keys written by hand, such as `disable-model-invocation` or `user-invocable`, are passed through to every target unchanged. One that disagrees with the declared audience is a warning on the targeted host where it matters; a plugin built for Claude Code alone gets none for using those keys.
- A skill that is renamed or left out on a host may still be referred to there, by name in other skills' text or in relative paths. Those references are not rewritten or reported yet.
