# Capability grid

The capability grid records what each agent host supports for skills and hooks. Transforms read it
instead of encoding support decisions themselves, so it is the one place where "does this host do
X?" is answered, and every answer carries the evidence behind it. This page describes the grid's
schema and the rule that decides whether an entry counts as verified.

The grid is internal to the package. It is not exported from the package root and is not part of
the public API.

- Schema: [`src/capability-grid/schema.ts`](../src/capability-grid/schema.ts)
- Data, one file per host: [`src/capability-grid/data/`](../src/capability-grid/data/)
- Lookup used by transforms: [`src/capability-grid/lookup.ts`](../src/capability-grid/lookup.ts)
- Outcome vocabulary shared with the rest of the package: [`src/outcome.ts`](../src/outcome.ts)
- Specification: [unified model, section 7](specs/unified-model.md#7-the-capability-grid)

## Hosts

| Id                 | Host             |
| ------------------ | ---------------- |
| `claude-code`      | Claude Code      |
| `codex`            | Codex            |
| `claude-ai-chat`   | Claude.ai Chat   |
| `claude-ai-cowork` | Claude.ai Cowork |

Each host has one JSON file under `data/`, named after its id. A file states `schemaVersion` and
`host`; the loader refuses a file whose `host` differs from the name it is filed under.

## Implementation and fidelity

Every statement about how a host supports a feature has two parts:

- **`implementation`**: `native` (the host's own form), `projection` (assembled from other host
  features), or `unavailable`.
- **`fidelity`**: the ways the result departs from the author's intent, using the spec's outcome
  names other than `native`: `stricter`, `weaker`, `late`, `widened`, `omitted`. An empty list
  means full fidelity. `native` is never a fidelity outcome, and names repeat at most once.

Keeping these apart lets a projection be fully faithful, and lets a native form still report a
loss. For example, Codex's user-only audience is native (`agents/openai.yaml`) but `weaker` for a
project skill, because the agent can still find the file by searching the workspace.

An `unavailable` implementation has no fidelity: what the build emits instead is the author's
fallback, not a property of the host.

## Skills

Per host, `skills` holds:

| Field             | Meaning                                                                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `audience`        | `userOnly`, `agentOnly` and `both` (spec section 5.1). Each may carry `scopes`, an override per installation scope (`project`, `plugin`) that replaces the whole statement, with its own evidence, for that scope. |
| `conditionalRead` | Reaching agent-only content through a table of conditional reads in a skill body (section 5.1).                                                                                                                    |
| `dynamicContext`  | Running a command on each activation and supplying its output (section 5.4).                                                                                                                                       |
| `invocationForms` | How text names a skill on the host: `/name`, `/plugin:name` or `$name`, per scope (section 5.2).                                                                                                                   |
| `frontmatter`     | Per non-floor `SKILL.md` key: `emit`, `relocate` (with a `target`) or `remove` (section 5.3).                                                                                                                      |
| `activation`      | How an `implicit`, `explicit` or `after-compaction` activation shows up to hooks: `skill-tool`, `file-read`, `shell-read`, `prompt-form` or `none`.                                                                |
| `limits`          | Caps on skill content, such as a body size on explicit load or what is retained after compaction, with an amount and a unit (`bytes`, `characters`, `tokens`).                                                     |

## Hooks

`hooks.moments` maps a host-neutral moment to how the host delivers it. Moment ids are
`session-start`, `prompt-submit`, `before-tool`, `after-tool`, `permission-request`,
`before-compaction`, `after-compaction`, `subagent-start`, `subagent-stop`, `stop`, `cwd-changed`,
`file-changed` and `model-switched`. A moment that is absent has not been recorded; that is a gap
in knowledge, not a statement that the host lacks it.

Each moment entry has one of three shapes:

- `native`, naming the host event in `nativeEvent`;
- `projection`, a moment the front door synthesizes, naming the mechanism in `synthesis`. Its
  fidelity always includes `late` and `weaker` (spec section 6.5);
- `unavailable`, which grants no power and has no fidelity.

Every entry states all six powers (`observe`, `add-context`, `block`, `change-input`, `ask-user`,
`change-output`), so "not granted" is never confused with "not recorded". A power grant may carry:

- `askProceeds` (on `ask-user` only): answering "ask the user" lets the action go ahead. This is
  the unsafe case in which the front door never emits "ask" (section 6.4).
- `blocksOnHandlerFailure` (on `block` only): whether the host blocks the action when the hook
  command exits with an error or times out. Where the host offers this only through a documented
  per-hook setting, the value records what that setting achieves and `detail` names the setting.

Tool-related moments may carry a `toolScope`, in the host's own tool names:

- `covered` and `excluded`: the tools the event is and is not delivered for. An event's presence
  does not establish coverage of every tool a hook may match (section 6.6).
- `outputRewrite`: the tools whose output a hook can rewrite at that moment.
- `coversFailedCalls`, on the `after-tool` moment only: per tool, whether the moment is delivered
  for a call of that tool that failed. The key `*` gives one answer for every covered tool, and a
  named tool's own entry takes precedence over it.
- `outputConstraints`: limits on what the hook receives or may return, such as a shell result
  with no exit code.

## Evidence

Every statement cites at least one piece of evidence. An evidence item has a `kind`, a `ref` (a URL,
or a repository path such as an evaluation manifest under `evals/manifests/`), a `date`
(`YYYY-MM-DD`) and an optional `note`.

| Kind            | What it is                                                                                 | Extra fields                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `evaluation`    | A run of a fixed evaluation against the real host, judged by the criterion in its manifest | Required: `hostVersion`, `n` (trials counted), `result` (`pass`, `fail`, `conclusive`, `inconclusive`). Optional: `arm`. |
| `documentation` | The host's own published documentation                                                     | Optional `hostVersion`                                                                                                   |
| `source`        | Reading the host's source code at a stated revision                                        | Optional `hostVersion`                                                                                                   |
| `observation`   | Something seen in a live run that is not a passing evaluation, such as a smoke run         | Optional `hostVersion`, `n`                                                                                              |

`conclusive` is the passing result of a characterisation: an evaluation that has a conclusive
criterion instead of pass or fail (spec section 8).

Powers and tool scopes may cite their own evidence. When they cite none, they inherit the moment's.
Evaluation evidence is attached to the narrowest statement it establishes, so that one evaluation
of a single power does not make the whole moment read as verified.

### Verified or unverified

A statement is **verified** when its evidence includes at least one evaluation with result `pass`
or `conclusive`, and no evaluation with result `fail`. Everything else reads as **unverified**:

- documentation, source reading and observations never verify on their own;
- an `inconclusive` evaluation neither verifies nor refutes;
- a failing evaluation keeps a statement unverified even beside a passing one, until the statement
  is corrected to what the evaluation showed and re-evaluated.

### Enabled by default

The lookup reports, for each skill feature, whether the build may use it without the author's
opt-in. This applies the evidence gate of spec sections 3 and 8:

| Implementation | Enabled by default                                                      |
| -------------- | ----------------------------------------------------------------------- |
| `native`       | Yes, even while unverified. It stays marked unverified until evaluated. |
| `projection`   | Only when verified. Until then the author must opt in.                  |
| `unavailable`  | Never. The author's declared fallback applies.                          |

This is the evidence gate only. Transforms still apply the spec's other rules, such as the
per-plugin author choice Codex requires before a hook-based dynamic-context projection is used
(section 5.4).

## Changing the grid

- Add or correct a fact in the host's data file, citing its evidence. Leave a fact out rather than
  guessing; an absent moment or a missing entry is reported as unknown.
- A new evaluation result is recorded as `evaluation` evidence with the host version and the number
  of trials it counted, on the statement it establishes.
- The tests validate every data file against the schema, so a malformed entry fails the check.
