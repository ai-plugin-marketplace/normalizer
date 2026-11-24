---
'@ai-plugin-marketplace/normalizer': minor
---

`projectPluginForHosts` now carries the frontmatter keys an author wrote in a `SKILL.md` to Claude Code and Codex, keeping, relocating or removing each as the host requires.

- Codex: a hand-written `disable-model-invocation` that states true is moved to `agents/openai.yaml` beside the skill as `policy.allow_implicit_invocation: false`, and the key is taken out of `SKILL.md`. One that states false is left in place: it states the Codex default, and Codex ignores the key. An existing `agents/openai.yaml` keeps its other content, its line endings and its byte-order mark. Every other key is kept: Codex reads `name`, `description` and `metadata` and ignores the rest. Before this change the key was passed through and the skill was not restricted on Codex.
- `disable-model-invocation` and `user-invocable` are read as Claude Code reads a boolean field: `yes`, `on` and `1` state true, `no`, `off` and `0` state false, in any letter case, quoted or not. This also applies to the existing `skill-audience-conflict` check. A `disable-model-invocation` value outside those forms is kept on Codex, with a `schema-invalid` warning.
- An `agents/openai.yaml` that itself states `policy.allow_implicit_invocation: true` is the author's statement about Codex. It is kept against a `disable-model-invocation` key, with a `skill-audience-conflict` warning that names both. A declared `audience: user` overrides the file, as before.
- Claude Code: every key is kept, as before.
- Each file is written at most once per host. A user-only audience and a hand-written `disable-model-invocation: true` set the same Codex policy and give one write.
- A relocated or removed key is reported as a `FeatureOutcome` with the feature `skills.frontmatter` and the subject `<skill>#<key>`. `HostProjection.outcomes` therefore holds more than one outcome per skill when such a key is present.
- A key that restricts a skill (`disallowed-tools`, `paths`, `disable-model-invocation`, `user-invocable`) is never lost silently:
  - If `agents/openai.yaml` cannot be edited to carry `disable-model-invocation`, the skill is left out of Codex and the build fails for Codex (`source-unreadable` or `schema-invalid`, `hard`). The key's outcome and the skill's audience outcome are both `unavailable` with that finding, the same shape a user-only audience gives for the same file.
  - Where a host keeps such a key but does not read it, the restriction does not apply there, and a `skill-frontmatter-unenforced` warning says so for each skill and key. On Codex that is `paths`, `disallowed-tools` and `user-invocable: false`. For `user-invocable` this replaces the `skill-audience-conflict` warning Codex used to get, and no longer depends on Claude Code being targeted. It is not given for an invocation key beside a declared `audience` of `user` or `agent`, which is what the host is built from.
- A hand-written `disable-model-invocation: true` on an agent-only skill kept on Codex under the `agent-only-` prefix leaves only the user able to invoke it there. That is now a `skill-audience-conflict` warning on Codex.
- `FindingCode` gains `skill-frontmatter-removed`, `skill-frontmatter-unenforced` and `skill-frontmatter-unrecorded`. A consumer that switches exhaustively over `FindingCode` needs to handle them.
  - `skill-frontmatter-removed`: a key is removed from a host that does not accept it. It is `soft` for a key that only configures the skill, which includes `allowed-tools` (it pre-approves tools, so without it the skill asks for permission more often). For a key that restricts the skill it is `hard`, and the skill is left out of that host. No host this package builds for removes a key today.
  - `skill-frontmatter-unenforced`: described above. Always `soft`.
  - `skill-frontmatter-unrecorded`: a key is kept on a host although what the host does with it is not established. Reported once per key and host, `soft`.
- The capability grid records that Codex ignores frontmatter keys it does not read and ignores an `agents/openai.yaml` it cannot deserialize, and lists every key of the Claude Code frontmatter reference.

Cursor, Gemini CLI, Kiro, Open Plugins and Vercel Skills are unchanged: the keys of the skills they keep are left as written. On those targets the `skill-audience-conflict` warning for a hand-written invocation key is still given when Claude Code is targeted too.
