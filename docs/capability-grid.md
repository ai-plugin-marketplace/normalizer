# Capability grid

The capability grid records what each agent host supports for skills, hooks and MCP servers. Transforms read it
instead of encoding support decisions themselves, so it is the one place where "does this host do
X?" is answered, and every answer carries the evidence behind it. This page describes the grid's
schema and the rule that decides whether an entry counts as verified.

The grid is internal to the package. It is not exported from the package root and is not part of
the public API.

- Schema: [`src/capability-grid/schema.ts`](../src/capability-grid/schema.ts)
- Data, one file per host: [`src/capability-grid/data/`](../src/capability-grid/data/)
- The same data embedded for loading:
  [`src/capability-grid/data.generated.ts`](../src/capability-grid/data.generated.ts)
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

`unavailable` is always reported with exactly `[omitted]`, and `omitted` appears with no other
implementation (spec section 4). This holds for skill features and for moments alike.

## Skills

Per host, `skills` holds:

| Field             | Meaning                                                                                                                                                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audience`        | `userOnly`, `agentOnly` and `both` (spec section 5.1).                                                                                                                                                                      |
| `conditionalRead` | Reaching agent-only content through a table of conditional reads in a skill body (section 5.1).                                                                                                                             |
| `dynamicContext`  | Running a command on each activation and supplying its output (section 5.4), with one statement per mechanism: `native`, `hook` and `bodyRewrite`.                                                                          |
| `invocationForms` | How text names a skill on the host: `/name`, `/plugin:name`, `$name` or `$plugin:name`, per scope (section 5.2).                                                                                                            |
| `frontmatter`     | `keys`: per non-floor `SKILL.md` key, `emit`, `relocate` (with a `target`) or `remove` (section 5.3). `unlisted`: the host's rule for every other key.                                                                      |
| `activation`      | How an `implicit`, `explicit` or `after-compaction` activation shows up to hooks: `skill-tool`, `file-read`, `shell-read`, `prompt-form` or `none`.                                                                         |
| `retention`       | The host's retention of skill content after compaction: a `subject`, an `outcome` (`kept`, `dropped`, `truncated`), what it applies to, optionally a scope, and the cap as `amount` and `unit` (required with `truncated`). |
| `limits`          | Constraints on skill content beyond retention, such as a body size on explicit load, with an amount and a unit (`bytes`, `characters`, `tokens`).                                                                           |

Each statement of `audience`, `conditionalRead` and `dynamicContext`, and each frontmatter key, may
carry `scopes`: an override per installation scope (`project`, `plugin`) that replaces the whole
statement, with its own evidence, for skills in that scope. A statement with overrides cannot be
read without naming the scope; the lookup throws rather than return the general statement, which may
be more optimistic than every scope it covers.

A statement may set `requiresAuthorChoice: true` when the spec requires the author's explicit
choice before the form is used, whatever its evidence. Codex's hook-based dynamic context is one:
a plugin with hooks cannot appear in the public plugin directory, so the author chooses it per
plugin (section 5.4). The body rewrite is recorded beside it as a separate projection. The choice
belongs to the host form, not to a scope, so every override of such a statement sets it too.

Retention entries are what the build report reads to record where output may be lost after
compaction (section 5.4). On Claude Code, each invoked skill body is truncated to 5,000 tokens and
all of them together are capped at 25,000, the oldest dropped first.

`frontmatter.unlisted` is `emit` or `remove`. On Claude.ai it is `remove`, because a skill upload
accepts only a fixed set of keys. On Claude Code and Codex it is `emit`: both ignore a key they do
not read, without an error. Where the host's treatment of other keys is not established, `unlisted`
is absent and the lookup gives no answer for an unlisted key; a build then keeps the key and warns.

`frontmatter.keys` lists the keys a host reads, and the keys a build must relocate or remove. A
key entry may also carry `honoured`, a boolean: `false` means the host does not honour the key’s
meaning and drives the warning in spec section 5.3; absence makes no assertion. A
relocation's `target` is prose; how it is written belongs to the transform, which refuses a
relocation it does not know.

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
- `unavailable`, reported with `[omitted]`, which grants no power.

A moment may carry `invocationDeadline`, a positive finite number of seconds for the host's hook
invocation deadline, backed by documentation evidence. Absence means the deadline is unknown.
A moment may also carry `contextLimit`, an object `{ amount, unit }`: `amount` is a positive finite
number and `unit` is a string naming the host's counting unit for the combined context limit.
Absence means no known limit. These fields govern the front door's budget and context handling
(spec section 6.7).

Every entry states all six powers (`observe`, `add-context`, `block`, `change-input`, `ask-user`,
`change-output`), so "not granted" is never confused with "not recorded". On a `native` or
`projection` moment, two safety facts used by the build checks of spec section 6.4 are required,
each `true`, `false` or `unknown`:

- `blocksOnHandlerFailure`, on every granted `block`: whether the host, by default, blocks the
  action when the hook command exits with an error or times out. `unknown` is read as "does not
  block".
- `askProceeds`, on `ask-user`: whether answering "ask the user" lets the action go ahead, the
  unsafe case in which the front door never emits "ask". `unknown` is read as "proceeds".

Where a per-hook setting changes the failure default, `block` also carries `failureBlockingSetting`:
the setting as written in the host's hooks file and the first host version that honours it. It is
recorded only on a granted `block` whose default is not `true`, and `failureBlockingSetting` in the
lookup reports it with the evidence that applies and whether that evidence verifies it. Claude
Code's default is `false`, and `onFailure: "block"` from 2.1.295 makes a failing hook block on the
events where it applies. A transform that relies on blocking after a failure must emit the setting
and report that host version with a warning; enforcement remains open (spec section 9).

Tool-related moments may carry a `toolScope`. Each list holds tool entries, in the host's own
tool names, with an optional `note` and optional evidence of their own:

- an exact `tool` name, with any `aliases` the host also matches it by (Codex matches
  `apply_patch` as `Edit` or `Write` too); or
- a regular expression `pattern`, matched against the whole tool name: `mcp__.*` matches every
  MCP tool, and `mcp__` matches nothing longer.

The lists are:

- `covered` and `excluded`: the tools the host documents, or an evaluation establishes, as delivered
  and not delivered. An event's presence does not establish coverage of every tool a hook may match
  (section 6.6), so a tool the host does not name is not recorded rather than covered by a
  catch-all.
- `observed`: tools whose behaviour at the moment was seen in a live run but which are not
  documented as covered, including a tool seen not to reach it, with that run as evidence. They
  are kept out of `covered`, so nothing relies on their coverage.
- `outputRewrite`: the tools whose output a hook can rewrite at that moment.
- `outputConstraints`: limits on what the hook receives or may return, such as a shell result
  with no exit code.

`coversFailedCalls` records whether a failed call of a tool is delivered at the `after-tool`
moment: `true`, `false` or `unknown`, where `unknown` is read as "not delivered". Every `covered`
entry there states it, an `observed` entry there may, and no other entry has it.

`toolCoverage` answers where a tool stands at a moment: it consults `excluded`, then `observed`,
then `covered`, and reports the first entry that matches, with how it matched. Within a list an
exact name or alias wins over any pattern, and the first matching pattern wins, so a pattern that
matches every name must come last in its list. A tool no entry matches is not recorded.
`failedCallCoverage` reads the same answer at `after-tool`: an excluded tool is never delivered.

## MCP servers

`mcp` maps each feature a plugin's MCP server can ask for to one statement of support, with
`implementation`, `fidelity`, `mechanism` and `evidence` as elsewhere. The features are
`transport.*` (how the host reaches a server), `text.*` (what it fills in within configured values),
`stdio.*` and `http.*` (local and remote servers), `enabled` and `tool-filter`. Spec section 10 gives
the mapping they stand for.

The general statement is about a plugin's servers. A `project` override under `scopes` replaces it for
servers in a project's or user's configuration.

A host that records `mcp` records every feature. Claude Code and Codex do. The two Claude.ai hosts have
no `mcp` section, and `mcpSupport` returns `undefined` for them.

## Evidence

Every statement cites at least one piece of evidence. An evidence item has a `kind`, a `ref` (a URL,
or a repository path such as an evaluation result summary under `evals/results/`), a `date`
(`YYYY-MM-DD`) and an optional `note`.

| Kind            | What it is                                                                                 | Extra fields                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `evaluation`    | A run of a fixed evaluation against the real host, judged by the criterion in its manifest | Required: `hostVersion`, `model`, `n` (trials counted), `result` (`pass`, `fail`, `conclusive`, `inconclusive`). Optional: `arm`. |
| `documentation` | The host's own published documentation                                                     | Optional `hostVersion`                                                                                                            |
| `source`        | Reading the host's source code at a stated revision                                        | Optional `hostVersion`                                                                                                            |
| `observation`   | Something seen in a live run that is not a passing evaluation, such as a smoke run         | Optional `hostVersion`, `model`, `n`                                                                                              |

`conclusive` is the passing result of a characterisation: an evaluation that has a conclusive
criterion instead of pass or fail (spec section 8). Results hold per host version and model, so an
evaluation names both; `model` is the model the host ran, as the host resolved it.

An evaluation's `ref` names its result summary, `evals/results/<n>.md`. The summary names the
manifest under `evals/manifests/` and records, per arm, the host version, model, trial count,
criterion, observed counts, outcome and run dates, and which run counts when an arm was re-run.
The raw run records (the frozen manifest, transcripts and `result.json` per turn, described in
[`evals/README.md`](../evals/README.md#evidence-and-assertions)) are not kept in this repository;
the evidence `note` states what the runs showed for that statement.
Documentation evidence cites the host's own page. Where a host has no page for a fact and the open
Agent Skills standard is the source, the note says so.

Powers, tool scopes and tool entries may cite their own evidence. When they cite none, they inherit
the enclosing statement's. Evaluation evidence is attached to the narrowest statement it
establishes: a single power rather than the whole moment, a single tool entry rather than the whole
tool scope, and the scope override for the scope it ran in. One evaluation therefore never makes a
statement it did not test read as verified.

### Verified or unverified

A statement is **verified** when its evidence includes at least one evaluation with result `pass`,
or a `conclusive` characterisation attached to the statement itself, and no evaluation with result
`fail`. Everything else reads as **unverified**:

- documentation, source reading and observations never verify on their own;
- an `inconclusive` evaluation neither verifies nor refutes;
- a failing evaluation keeps a statement unverified even beside a passing one, until the statement
  is corrected to what the evaluation showed and re-evaluated;
- an evaluation, including a `conclusive` characterisation, verifies only the statement it is
  attached to. A statement that inherits its enclosing entry's evidence is verified by an inherited
  `pass` and refuted by an inherited `fail`, but never verified by an inherited `conclusive`
  result, whose criterion establishes only the fact it was attached to.

A verification holds for later host versions until a run against a later version fails. Each
evaluation records the host version it ran on, so the grid shows how recent it is.

### Enabled by default

The lookup reports, for each skill feature and each moment, whether the build may use it without
the author's opt-in. This applies the evidence gate of spec sections 3 and 8:

| Implementation | Enabled by default                                                      |
| -------------- | ----------------------------------------------------------------------- |
| `native`       | Yes, even while unverified, unless a failing evaluation contradicts it. |
| `projection`   | Only when verified. Until then the author must opt in.                  |
| `unavailable`  | Never. The author's declared fallback applies.                          |

A native mapping stays marked unverified until an evaluation passes, and is used by default
whatever its other evidence. A failing evaluation in its evidence contradicts it: the mapping is
not used by default, the author's declared fallback applies as on a host without it, and the build
warns, naming the grid statement, the host and each failing evaluation.

The `projection` rule is the evidence gate on projections that emulate a feature: conditional read,
the dynamic-context projections and synthesized moments. A fallback the author declares, such as
the `agent-only-` prefix chosen by `audience-fallback: widen`, is the author's opt-in and needs no
evaluation; it is not a grid statement.

A synthesized moment is a `projection` and follows the same rule. A statement with
`requiresAuthorChoice` is never enabled by default, however strong its evidence.

## Targets outside the grid

A plugin may be built for targets the grid does not describe: Cursor, Gemini CLI, Kiro and the Open
Plugins and Vercel Skills formats. Nothing confirms that they enforce a skill's audience, so a
skill restricted to the user or to the agent, or whose audience declaration cannot be used, is left
out of each of them with a warning per skill and target, except where a gap below makes that
impossible. They report no outcomes.

The grid records the known gaps of these targets in `data/targets.json`, a section of its own kept
apart from the hosts so that nothing stated about hosts applies to them. Each gap names the target,
the feature it concerns (as outcomes name features), a sentence a build warning quotes, and the
evidence for it, as every grid statement does. `targetGap` reads one.

| Target        | Feature           | Gap                                                                                                                                                                                    |
| ------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vercel Skills | `skills.audience` | Installs skills by scanning the plugin's authored source, so a build cannot leave a skill out. A restricted skill stays available to both the user and the agent, and the build warns. |

## Loading

`loadCapabilityGrid` parses and validates the embedded data once and returns the same deeply frozen
grid to every caller. The data is embedded in `data.generated.ts` as JSON text rather than read from
disk, so loading needs no file access and survives bundling, and its values are typed as plain
strings so that the data does not add literal types to the compiled program. A test fails when the
generated module differs from the data files.

## Changing the grid

- Add or correct a fact in the host's data file, citing its evidence. Leave a fact out rather than
  guessing; an absent moment or a missing entry is reported as unknown. Then run
  `pnpm run fix:grid-data` to regenerate the embedded module.
- A new evaluation result is recorded as `evaluation` evidence with the host version, the model and
  the number of trials it counted, on the narrowest statement it establishes.
- The tests validate every data file against the schema, so a malformed entry fails the check.
