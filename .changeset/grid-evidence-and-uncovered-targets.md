---
'@ai-plugin-marketplace/normalizer': minor
---

Follow the capability grid's evidence more strictly, and leave restricted skills out of targets the grid does not describe.

- A host's own audience control is no longer used by default when the capability grid records a failing evaluation of it. The skill is then handled as on a host without that control (left out, or for an agent-only skill with `audience-fallback: widen`, kept under the `agent-only-` prefix), and a new `soft` finding, `native-form-refuted`, names the grid statement, the host and each failing evaluation.
- A conclusive characterisation now verifies only the grid statement it is attached to. A power, tool entry or failure-blocking setting that inherits its moment's or scope's evidence is no longer verified by an inherited conclusive result; an inherited pass still verifies and an inherited failure still refutes.
- Where the grid enables the conditional-read projection on a host that cannot hide an agent-only skill, that projection applies whatever `audience-fallback` says. This package cannot build it yet, so `projectPluginForHosts` reports a new `hard` finding, `projection-not-implemented`, for that host instead of throwing.
- On Cursor, Gemini CLI, Kiro and Open Plugins, a skill restricted to the user or to the agent, or whose audience declaration cannot be used, is now left out with a `skill-audience-omitted` warning per skill and target, instead of being emitted for both. `audience-fallback: widen` does not apply there.
- Vercel Skills installs skills from the authored source, so a skill cannot be left out there: it is kept, with a `skill-audience-unenforced` warning that its restriction cannot be honoured on Vercel Skills.
- New `hostForTarget(target)` (beta) returns the unified model's host for a build target (`claude-code` for `claude`, `codex` for `codex`, otherwise `undefined`). It is the same value as `HostProjection.host` and the `host` of every outcome.
- `FindingCode` gains `native-form-refuted` and `projection-not-implemented`. A consumer that switches exhaustively over `FindingCode` needs to handle them.
