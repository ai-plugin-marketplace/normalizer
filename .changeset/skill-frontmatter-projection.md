---
'@ai-plugin-marketplace/normalizer': minor
---

`projectPluginForHosts` now carries the frontmatter keys an author wrote in a `SKILL.md` to Claude Code and Codex, keeping, relocating or removing each as the host requires.

- Codex: a hand-written `disable-model-invocation: true` is moved to `agents/openai.yaml` beside the skill as `policy.allow_implicit_invocation: false`, and the key is taken out of `SKILL.md`; `disable-model-invocation: false` is only taken out. An existing `agents/openai.yaml` keeps its other content. Every other key is kept: Codex reads `name`, `description` and `metadata` and ignores the rest. Before this change the key was passed through and the skill was not restricted on Codex.
- Claude Code: every key is kept, as before.
- Each file is written at most once per host. A user-only audience and a hand-written `disable-model-invocation: true` set the same Codex policy and give one write.
- A relocated or removed key is reported as a `FeatureOutcome` with the feature `skills.frontmatter.<key>` and the skill's name as its subject. `HostProjection.outcomes` therefore holds more than one outcome per skill when such a key is present.
- If `agents/openai.yaml` cannot be edited, the build fails for Codex (`source-unreadable` or `schema-invalid`, `hard`) and the key is left in place. A value that is not `true` or `false` is kept, with a `schema-invalid` warning.
- `FindingCode` gains `skill-frontmatter-removed` and `skill-frontmatter-unrecorded`. A consumer that switches exhaustively over `FindingCode` needs to handle them.
  - `skill-frontmatter-removed`: a key is removed from a host that does not accept it. It is `soft` for a key that only configures the skill, which includes `allowed-tools` (it pre-approves tools, so without it the skill asks for permission more often), and `hard` for a key that restricts it (`disallowed-tools`, `paths`, `disable-model-invocation`, `user-invocable`), because removing it would lift the restriction on that host. No host this package builds for removes a key today.
  - `skill-frontmatter-unrecorded`: a key is kept on a host although what the host does with it is not established. Reported once per key and host, `soft`.
- The `skill-audience-conflict` warning is no longer given on Codex for `disable-model-invocation: true`, which Codex now honours. It is still given there for `user-invocable: false`, which Codex ignores.
- The capability grid records that Codex ignores frontmatter keys it does not read, and lists every key of the Claude Code frontmatter reference.

Cursor, Gemini CLI, Kiro, Open Plugins and Vercel Skills are unchanged: their keys are left as written.
