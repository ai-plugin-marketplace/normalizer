# @ai-plugin-marketplace/normalizer

## 0.3.1

### Patch Changes

- [#45](https://github.com/ai-plugin-marketplace/normalizer/pull/45) [`10ad119`](https://github.com/ai-plugin-marketplace/normalizer/commit/10ad119443c5d40969345e24d4d119c932dca783) Thanks [@mike-north](https://github.com/mike-north)! - The Cursor and Gemini hook converters now read `hooks/claude.yaml` through the same shared parse as the Claude target, and the Claude hooks schema has moved to a shared module. Converter output is unchanged for every input that converted before. The Cursor converter no longer throws on a `null` matcher block, a `null` entry in a block's `hooks` list, or a non-list `hooks` value inside a block; it drops them, as it already did other content it cannot map.

  The Cursor, Gemini and Kiro tool-name tables are now read from one shared table, with unchanged contents.

- [#43](https://github.com/ai-plugin-marketplace/normalizer/pull/43) [`886353a`](https://github.com/ai-plugin-marketplace/normalizer/commit/886353af414838f7ad2844d689708886cc3454d9) Thanks [@mike-north](https://github.com/mike-north)! - Restructure the skill transforms internally: each skill is carried to a host through one per-host draft that the frontmatter and audience transforms edit in turn, and the drafts are rendered once. Projection results are unchanged.

  Scope: a skill's frontmatter is still written as YAML to check that it can be written, because only the YAML writer itself is an exact check and findings must match the previous release. It is written once per skill when the plugin is read (without the source keys), and once on a host where the frontmatter transform edits the skill's keys, unless that host leaves the skill out because of its audience and does not check the skill's hand-written invocation keys there. The text each check writes is reused for the host's `SKILL.md`. Rendering writes a `SKILL.md` again only when the audience transform gives the skill its prefixed name, or a native control the frontmatter does not already state with that value. These checks are the only writes whose text can go unused: when no host writes that frontmatter unchanged, or when the skill is left out of the host afterwards for another reason.

- [#50](https://github.com/ai-plugin-marketplace/normalizer/pull/50) [`416e1cb`](https://github.com/ai-plugin-marketplace/normalizer/commit/416e1cbf44256571b106f925a0ccc7aef6f5473c) Thanks [@mike-north](https://github.com/mike-north)! - Describe each build target in one internal table, from which `hostForTarget` and the skill transforms' view of a target are derived. No change to `HostTarget`, `HostProjection` or `hostForTarget`.

- [#46](https://github.com/ai-plugin-marketplace/normalizer/pull/46) [`215cd20`](https://github.com/ai-plugin-marketplace/normalizer/commit/215cd204d18582c738dd423c694d27a77dfa5793) Thanks [@mike-north](https://github.com/mike-north)! - The Claude Code, Codex and Cursor plugin manifest schemas now share one definition of their common fields, so they cannot drift apart by accident. Cursor manifests now get the same error messages as the other hosts for a malformed `name` or `version`. Unused internal MCP config, Gemini agent frontmatter and legacy marketplace schemas were removed.

## 0.3.0

### Minor Changes

- [#30](https://github.com/ai-plugin-marketplace/normalizer/pull/30) [`95a531d`](https://github.com/ai-plugin-marketplace/normalizer/commit/95a531dfbd26eb94b66572bc4b708fcb8d1c3844) Thanks [@mike-north](https://github.com/mike-north)! - Validate Claude hooks in the auto-loaded `hooks/hooks.json`, carrying over tools PR [#123](https://github.com/ai-plugin-marketplace/normalizer/issues/123).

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
  - A `hooks/` folder or `hooks/hooks.json` that is a symlink, a `hooks` file in place of the folder,
    or an unreadable one is a hard finding. Hand-written `command`, `http`, `prompt`, `agent` and
    `mcp_tool` handlers must carry their required fields (an `http` url must be an http(s) URL), and a
    matcher must be a string. The YAML source rejects a blank command.
  - Migration hints send hooks to `hooks/claude.yaml` only when every handler is a command on an event
    it supports, and otherwise to one hand-written `hooks/hooks.json`.
  - `validateClaudePlugin` describes a plugin tree at rest: it reports a `hooks/hooks.json` that
    changes while it is being read, but changes made by another process during or after validation
    are out of scope. `isGeneratedHooksFile` always receives an absolute path.
  - Cursor: a case variant of `./hooks/claude.json` (for example `./Hooks/Claude.json`) is reported
    unless a regular file other than the retired one answers to that spelling.
  - New exports: `CLAUDE_HOOKS_FILENAME`, `CLAUDE_HOOKS_SOURCES`, `serializeClaudeHooksJson` and
    `ValidateClaudePluginOptions`.

## 0.2.0

### Minor Changes

- [#26](https://github.com/ai-plugin-marketplace/normalizer/pull/26) [`f38922e`](https://github.com/ai-plugin-marketplace/normalizer/commit/f38922e9eab3d1e78497c26cdf5e3c21b15cb7ce) Thanks [@mike-north](https://github.com/mike-north)! - Emit Kiro powers in the Agent Plugins format while continuing to accept legacy powers.

- [#22](https://github.com/ai-plugin-marketplace/normalizer/pull/22) [`f9bda8b`](https://github.com/ai-plugin-marketplace/normalizer/commit/f9bda8b7296c68114d2069457d2583a7be1818c3) Thanks [@mike-north](https://github.com/mike-north)! - `projectPluginForHosts` now carries the frontmatter keys an author wrote in a `SKILL.md` to Claude Code and Codex, keeping, relocating or removing each as the host requires.

  - Codex: a hand-written `disable-model-invocation` that states true is moved to `agents/openai.yaml` beside the skill as `policy.allow_implicit_invocation: false`, and the key is taken out of `SKILL.md`. One that states false is left in place: it states the Codex default, and Codex ignores the key. An existing `agents/openai.yaml` keeps its other content, its line endings and its byte-order mark. Every other key is kept: Codex reads `name`, `description` and `metadata` and ignores the rest. Before this change the key was passed through and the skill was not restricted on Codex.
  - `disable-model-invocation` and `user-invocable` are read as Claude Code reads a boolean field: `yes`, `on` and `1` state true, `no`, `off` and `0` state false, in any letter case, quoted or not. Other spellings of those numbers, such as `1.0`, are not read as booleans. This also applies to the existing `skill-audience-conflict` check. A `disable-model-invocation` value outside those forms is kept on Codex, with a `schema-invalid` warning.
  - An `agents/openai.yaml` that itself states `policy.allow_implicit_invocation: true` is the author's statement about Codex. It is kept against a `disable-model-invocation` key, with a `skill-audience-conflict` warning that names both. A declared `audience: user` overrides the file, as before.
  - Claude Code: every key is kept, as before.
  - Each file is written at most once per host. A user-only audience and a hand-written `disable-model-invocation: true` set the same Codex policy and give one write.
  - A relocated or removed key is reported as a `FeatureOutcome` with the feature `skills.frontmatter` and the subject `<skill>#<key>`. `HostProjection.outcomes` therefore holds more than one outcome per skill when such a key is present.
  - A key that restricts a skill (`disallowed-tools`, `paths`, `disable-model-invocation`, `user-invocable`) is never lost silently:
    - If `agents/openai.yaml` cannot be edited to carry `disable-model-invocation`, the skill is left out of Codex and the build fails for Codex (`source-unreadable` or `schema-invalid`, `hard`). The key's outcome and the skill's audience outcome are both `unavailable` with that finding, the same shape a user-only audience gives for the same file.
    - Where a host keeps such a key but does not read it, the restriction does not apply there, and a `skill-frontmatter-unenforced` warning says so for each skill and key. On Codex that is `paths`, `disallowed-tools` and `user-invocable: false`. For `user-invocable` this replaces the `skill-audience-conflict` warning Codex used to get, and no longer depends on Claude Code being targeted. A `paths` or `disallowed-tools` key with no value or an empty list restricts nothing and is not reported. Beside a declared `audience` of `user` or `agent`, which is what the host is built from, an invocation key the host does not read is not reported when it restricts the skill to the declared audience, and is a `skill-audience-conflict` warning when it restricts it to the other one (`audience: user` with `user-invocable: false` on Codex).
  - A hand-written `disable-model-invocation: true` on an agent-only skill kept on Codex under the `agent-only-` prefix leaves only the user able to invoke it there. That is now a `skill-audience-conflict` warning on Codex.
  - `FindingCode` gains `skill-frontmatter-removed`, `skill-frontmatter-unenforced` and `skill-frontmatter-unrecorded`. A consumer that switches exhaustively over `FindingCode` needs to handle them.
    - `skill-frontmatter-removed`: a key is removed from a host that does not accept it. It is `soft` for a key that only configures the skill, which includes `allowed-tools` (it pre-approves tools, so without it the skill asks for permission more often). For a key that restricts the skill it is `hard`, and the skill is left out of that host. No host this package builds for removes a key today.
    - `skill-frontmatter-unenforced`: described above. Always `soft`.
    - `skill-frontmatter-unrecorded`: a key is kept on a host although what the host does with it is not established. Reported once per key and host, `soft`.
  - The capability grid records that Codex ignores frontmatter keys it does not read and ignores an `agents/openai.yaml` it cannot deserialize, and lists every key of the Claude Code frontmatter reference.

  Cursor, Gemini CLI, Kiro, Open Plugins and Vercel Skills are unchanged: the keys of the skills they keep are left as written. On those targets the `skill-audience-conflict` warning for a hand-written invocation key is still given when Claude Code is targeted too.

## 0.1.0

### Minor Changes

- [#21](https://github.com/ai-plugin-marketplace/normalizer/pull/21) [`2808184`](https://github.com/ai-plugin-marketplace/normalizer/commit/280818495441c28f408556452fa92205258aaaea) Thanks [@mike-north](https://github.com/mike-north)! - Follow the capability grid's evidence more strictly, and leave restricted skills out of targets the grid does not describe.

  - A host's own audience control is no longer used by default when the capability grid records a failing evaluation of it. The skill is then handled as on a host without that control (left out, or for an agent-only skill with `audience-fallback: widen`, kept under the `agent-only-` prefix), and a new `soft` finding, `native-form-refuted`, names the grid statement, the host and each failing evaluation.
  - A conclusive characterisation now verifies only the grid statement it is attached to. A power, tool entry or failure-blocking setting that inherits its moment's or scope's evidence is no longer verified by an inherited conclusive result; an inherited pass still verifies and an inherited failure still refutes.
  - Where the grid enables the conditional-read projection on a host that cannot hide an agent-only skill, that projection applies whatever `audience-fallback` says. This package cannot build it yet, so `projectPluginForHosts` reports a new `hard` finding, `projection-not-implemented`, for that host instead of throwing.
  - On Cursor, Gemini CLI, Kiro and Open Plugins, a skill restricted to the user or to the agent, or whose audience declaration cannot be used, is now left out with a `skill-audience-omitted` warning per skill and target, instead of being emitted for both. `audience-fallback: widen` does not apply there.
  - Vercel Skills installs skills from the authored source, so a skill cannot be left out there: it is kept, with a `skill-audience-unenforced` warning that its restriction cannot be honoured on Vercel Skills.
  - New `hostForTarget(target)` (beta) returns the unified model's host for a build target (`claude-code` for `claude`, `codex` for `codex`, otherwise `undefined`). It is the same value as `HostProjection.host` and the `host` of every outcome.
  - `FindingCode` gains `native-form-refuted` and `projection-not-implemented`. A consumer that switches exhaustively over `FindingCode` needs to handle them.

- [`165a917`](https://github.com/ai-plugin-marketplace/normalizer/commit/165a9179b54c21cf9d1a02b5e71d432cfe288f70) Thanks [@mike-north](https://github.com/mike-north)! - Initial release. Host schemas, validators, hook transforms, the hook payload adapter, the Cursor controller shim, manifest scaffolds and the Gemini and Kiro bundlers, previously internal to `@ai-plugin-marketplace/core`, are now a standalone package with no dependency on marketplace structure.

- [#3](https://github.com/ai-plugin-marketplace/normalizer/pull/3) [`30221d0`](https://github.com/ai-plugin-marketplace/normalizer/commit/30221d04e7a96a85f265d6030406b4eb5866819b) Thanks [@mike-north](https://github.com/mike-north)! - Align the `open-plugins` target's validation and scaffolding with Agent Plugins 1.0.0. Move manifests from `.plugin/plugin.json` to root `plugin.json` and add the required `$schema` value `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json`. New scaffolds emit this identifier instead of `schemaVersion`.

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

- [#14](https://github.com/ai-plugin-marketplace/normalizer/pull/14) [`4a394b7`](https://github.com/ai-plugin-marketplace/normalizer/commit/4a394b76c92027da65dabc8e1c8eaf6bbce26939) Thanks [@mike-north](https://github.com/mike-north)! - Add types that describe a skill's audience declaration and how each feature reaches each host.

  - `SkillAudience` (`user`, `agent` or `both`), `SkillAudienceFallback` (`omit` or `widen`) and `SkillAudienceDeclaration` describe who may invoke a skill and, for an agent-only skill, what is built on a host that cannot hide it. The declaration is not yet read during builds.
  - `FindingCode` gains `skill-audience-invalid`, reserved for audience declarations that cannot be used as written. No build reports it yet.
  - `Implementation` (`native`, `projection` or `unavailable`) and `FidelityOutcome` with its value list `FIDELITY_OUTCOMES` (`stricter`, `weaker`, `late`, `widened`, `omitted`) name how a host delivers a feature and how the result departs from the author's intent.
  - `FeatureOutcome` (beta) records one feature on one targeted host: its implementation, its fidelity list and the findings that explain any loss. An `unavailable` feature always has the fidelity list `[omitted]`, and `omitted` appears with no other implementation.

- [#17](https://github.com/ai-plugin-marketplace/normalizer/pull/17) [`aed4182`](https://github.com/ai-plugin-marketplace/normalizer/commit/aed4182cbdcacdc7812e9f20ccaa51a63fbe817d) Thanks [@mike-north](https://github.com/mike-north)! - Add `projectPluginForHosts`, the entry point that carries a plugin's skill audience declarations to each targeted host.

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

### Patch Changes

- [#23](https://github.com/ai-plugin-marketplace/normalizer/pull/23) [`66cc26d`](https://github.com/ai-plugin-marketplace/normalizer/commit/66cc26d8855de17cf6638bea5b1c793a85a81211) Thanks [@mike-north](https://github.com/mike-north)! - Accept every server shape Kiro documents in a Kiro `mcp.json`. The Kiro validator previously required `command` on every server and reported a `schema-invalid` finding for remote servers and for documented options. A server entry is now either a local server (`command`, `args`, `env`) or a remote server (`url`, `headers`, `env`, `oauth`, `oauthScopes`), and both accept `disabled`, `autoApprove`, `disabledTools`, `timeout` and `timeoutMs`. Keys Kiro does not document, and entries with both or neither of `command` and `url`, are still rejected.
