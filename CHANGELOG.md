# @ai-plugin-marketplace/normalizer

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
