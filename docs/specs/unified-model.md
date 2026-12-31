# Unified content model and host capabilities

**Status:** Draft
**Spec version:** 0.6.0
**Last updated:** 2026-12-31
**Scope:** How an author states intent once for skills, hooks and MCP servers, how the normalizer carries that
intent to each agent host, and how it reports where a host cannot honour it.

## 1. Why this exists

The vendor-neutral specifications cover a small floor:

- **Agent Skills** defines a `SKILL.md` with `name`, `description`, `license`, `compatibility`,
  `metadata` and an experimental `allowed-tools`, plus bundled `scripts/`, `references/` and
  `assets/`.
- **Agent Plugins** v1.0.0 ([published text](https://agent-plugins.org/specification.md)) defines a
  `plugin.json` with identity fields, and two component kinds: skills and MCP servers. The 1.1.0
  working draft keeps the same two component kinds.

Neither says anything about who may invoke a skill, arguments, running a command when a skill
loads, commands, subagents, or hooks. Every host answers those questions differently. A plugin
that is more than plain skills plus MCP servers therefore needs either hand-maintained copies per
host or a tool that derives each host's form from one source. This package is that tool.

## 2. Goals

- An author states intent once, in host-neutral terms.
- For each host the plugin targets, the normalizer produces that host's native form where one
  exists, a projection where one is good enough, and reports the implementation and fidelity for
  every feature (§4).
- What each host supports is recorded in one tested artifact (§7), not spread across transforms.

## 3. Non-goals and constraints

- **No assumption about the kind of project.** Skills are not presumed to live in software
  projects or version-controlled checkouts. The model has no concept such as "needs a local
  project"; an author who knows a skill only makes sense on some hosts says so by targeting (§4.1).
- **No silent loss of a safeguard.** Where intent is a restriction, the normalizer never relaxes it
  on a host without the author having chosen that fallback (`widened`, §4; §4.3, §6.4). The one
  exception is a target that installs from the authored source and so cannot omit a skill (Vercel
  Skills, §4.2): there the build warns that the restriction cannot be honoured.
- **Projection defaults require evidence.** A projection that emulates a feature (the
  conditional-read projection in §5.1, the dynamic-context projections in §5.4 and synthesized
  moments in §6.5) requires an evaluation against the real host before it is enabled by default;
  until then, it requires the author's opt-in (§8). A fallback the author declares is the opt-in
  for a substitution built from the host's own forms and for a widened restriction, so neither
  needs an evaluation (§4); it does not lift the gate on a projection that emulates a feature. A
  native mapping is enabled by default while unverified, whatever its evidence, unless a failing
  evaluation contradicts it (§7).
- **Late is not the same as before.** A substitute may deliver a moment after the fact only if none
  of the hook's requested powers at that moment can change the outcome: the requested powers must
  be limited to **observe** and **add context**. This is the late-delivery rule used in §6.4 and §6.5.

## 4. Shape of the model

Every feature in the model has the same two parts:

- **Intent:** what the author wants, stated without reference to any host.
- **Fallback:** what substitute to build for a targeted host that cannot honour the intent.

For each feature and host, the normalizer reports two things: an **implementation**, which says how
the feature is delivered, and a **fidelity** list, which says how the delivered form departs from
the intent.

| Implementation | Meaning                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| native         | The normalizer emits the host's own form for the feature, or a fallback built from the host's own event or skill form. |
| projection     | The normalizer emulates the feature with what the host offers, or widens a restriction the author chose to widen.      |
| unavailable    | Nothing in that host's output delivers the feature.                                                                    |

The fidelity list holds zero or more of:

| Fidelity | Meaning                                                                     |
| -------- | --------------------------------------------------------------------------- |
| stricter | A more restrictive substitute is emitted.                                   |
| weaker   | A less effective substitute is emitted.                                     |
| late     | The moment is delivered after the fact, subject to §3's late-delivery rule. |
| widened  | A restriction was relaxed because the author chose that fallback.           |
| omitted  | The feature is left out of that host's output.                              |

An empty fidelity list means full fidelity: the host's output honours the intent as stated. The two
parts are independent, so a projection that evaluation shows to honour the intent fully is reported
as `projection` with an empty list. `unavailable` is always reported with the fidelity list
`[omitted]`, and `omitted` appears only with `unavailable`; `native` and `projection` never carry
`omitted`.

A fallback substitution is reported by the form it is built from:

- A substitution that uses the host's own event or skill form, such as a substituted power or
  `late` delivery through a native event (§6.4), is `native` with the fidelity it applies:
  `stricter`, `weaker` or `late`.
- A restriction the author chose to widen, by `widen` for a user-only skill or by the
  `agent-only-` prefix for an agent-only skill (§5.1), is `projection` with `widened`.

The author's declared fallback is the opt-in required by §3, so neither kind of substitution needs
an evaluation. The evidence gate in §3 and §8 applies to projections that emulate a feature: the
conditional-read projection (§5.1), the dynamic-context projections (§5.4) and synthesized moments
(§6.5). A synthesized moment is reported as `projection` with `late` and `weaker`. A `native`
implementation is enabled by default while unverified, unless a failing evaluation contradicts it
(§7).

### 4.1 Host targeting

A plugin declares the hosts it targets. A skill may narrow that list. Reports and build failures
are scoped to targeted hosts only.

### 4.2 Hosts

Claude.ai is treated as two hosts, because its chat surface and its Cowork surface support
different things. The initial host set for this model is Claude Code, Codex, Claude.ai Chat and
Claude.ai Cowork; Cursor, Gemini CLI and Kiro are re-expressed against the same model as it lands.

Each host has a stable id, used in reports and in evaluation outcome records: `claude-code`,
`codex`, `claude-ai-chat` and `claude-ai-cowork`. A plugin is built for build targets, which have
ids of their own. The normalizer exports the mapping from each build target to its grid host id,
so consumers do not maintain it themselves.

A plugin may also be built for targets the capability grid (§7) does not cover as hosts, such as
Cursor, Gemini CLI, Kiro and the Open Plugins and Vercel Skills distribution formats. The
normalizer cannot confirm that such a target enforces a skill's audience, so on each of them a
skill whose audience is user only or agent only is omitted, with a build warning per skill and
target. `widen` does not apply on these targets. A skill whose audience declaration cannot be used
as written, meaning an unrecognised value of either key, is omitted there too, and the build error
of §5.1 stands.

Vercel Skills is the exception: it installs skills by scanning the plugin's authored source, so the
build cannot leave a skill out there. For each such skill the build warns that the restriction
cannot be honoured on Vercel Skills, and the capability grid records this as a known gap (§7).

### 4.3 Fallback defaults

- Leaving a **skill** out of a host is the safe direction: the capability is absent. Omission is
  therefore an acceptable default for skills.
- Leaving a **hook that affects what happens next** out of a host is the unsafe direction: a guard
  is gone and nothing says so at run time. Such hooks have no default fallback (§6.4).

## 5. Skills

### 5.1 Audience

Each skill states who may invoke it: **user only**, **agent only**, or **both** (the default).

The author states audience in the source `SKILL.md` frontmatter:

```yaml
audience: agent # user | agent | both; default both
audience-fallback: widen # omit | widen; default omit
```

`audience-fallback` is meaningful only with `audience: agent`. `omit`, the default, never widens:
the skill is reached through the conditional-read projection where that is enabled for the host,
and is omitted otherwise. `widen` replaces omission only: where the conditional-read projection is
enabled for the host, by default or by the author's opt-in, the projection is used; where the skill
would otherwise be omitted, `widen` selects the `agent-only-` prefix fallback, including its build
failures. On targets the grid does not cover as hosts, `widen` does not apply (§4.2). With
`audience: user` or `audience: both`, `audience-fallback` has nothing to apply to: the build warns
and ignores it. An unrecognised value of either key is a build error. The
normalizer consumes both keys (removed from output, §5.3).

| Audience   | Claude Code | Codex                                                           | Claude.ai Chat / Cowork   |
| ---------- | ----------- | --------------------------------------------------------------- | ------------------------- |
| user only  | native      | native, through a generated `agents/openai.yaml` beside a skill | not supported (see below) |
| agent only | native      | not supported (see below)                                       | not supported (see below) |
| both       | native      | native                                                          | native                    |

**User only, where the host cannot enforce it.** Default fallback: the skill is omitted for that
host and the build warns, naming the skill and the host, so the author can confirm the plugin still
works without it. The author may instead choose **widen**: the skill is emitted as invocable by
both on that host only, and is reported as `projection` with `widened` (§4). The restriction stays
enforced on every host that supports it. Stating audience "both" is a different statement: it
relaxes the restriction everywhere. User-only widen has no declaration yet (§9).

**Agent only, where the host cannot hide it.** The conditional-read projection emits the content
as a plain reference file. It is reached through a table (rows of "when this happens, read this
file") in a skill body:

- in each skill that already references it, when there are any;
- otherwise in one generated entry-point skill for the plugin, whose description carries the
  triggers and whose body is the table.

The conditional-read projection uses the progressive-disclosure behaviour described by the Agent
Skills specification, but its reliability requires evaluation (§8). If it is unavailable or has
not passed evaluation for a host, the default is to omit the skill from that host and issue a build
warning naming the skill and host. The author can opt into an unevaluated projection under §3.

The author may instead opt, with `audience-fallback: widen`, to keep a skill with an `agent-only-`
prefix on a host where it would otherwise be omitted. The prefix signals the intended audience but
leaves direct user invocation possible, so it is reported as `projection` with `widened` (§4). The
declaration is the opt-in required by §3, so the prefix fallback needs no evaluation. It is never
selected automatically, including when the conditional-read projection fails evaluation.

Skill names permit only lowercase letters, digits and single hyphens, up to 64 characters, and must
match the directory name. A prefixed skill uses the prefixed name for its directory too. If the
result exceeds 64 characters or conflicts with another skill's name in that host's output, the
build fails for that host. The diagnostic identifies both skills for a collision, or the skill and
the 64-character limit for an overlong name. For example, a 53-character name fits with the prefix;
a 54-character name does not. Prefixing `foo` conflicts with an existing `agent-only-foo` skill.

### 5.2 Invocation references

How a skill or command is invoked differs per host (`/name`, `/plugin:name`, `$name`), and a
projection can change it further (a renamed skill, a skill that became a reference file). Any text
that tells a reader or an agent how to invoke something must therefore render per host.

- Authors mark an invocation reference explicitly. The normalizer renders each marker in the form
  the target host uses.
- A lint rule detects an unmarked mention of something that is projected and offers the marker as
  an automatic fix. Detection never rewrites build output.
- A marker that points at something omitted for a host is reported as a broken reference for that
  host, naming both ends.

The marker syntax is not yet decided (§9).

### 5.3 Non-floor frontmatter

Some hosts reject skill frontmatter keys outside the floor, and some want the same information in a
separate file. Emitting, relocating or removing each key per host is a correctness requirement of
every build, independent of any projection.

The `audience` and `audience-fallback` keys (§5.1) exist only in the source. The normalizer reads
them and removes them from every host's output.

For each authored key whose grid entry has `honoured: false`, the build emits a soft
`skill-frontmatter-unenforced` warning per skill, key and host: the host does not honour the
key’s meaning even if it retains the text. This field is the source of truth for that warning.
Codex records `false` for `user-invocable`, `disallowed-tools` and `paths`.

For each key removed or relocated, the outcome has feature `skills.frontmatter` and subject
`<skill>#<key>`, using the authored key; keys retained in place have no frontmatter outcome.
No Claude.ai-specific opt-in is defined until a Claude.ai target exists.

### 5.4 Dynamic context

Intent: each activation of a skill runs its command and supplies the current output as skill
content. After compaction, the most recent output is re-surfaced within the host’s documented
retention limits. For each host, the normalizer build report records potential loss where the
retention limits in the capability grid (§7) allow that output to be dropped or truncated. Where
the front door runs, it also adds a runtime diagnostic. A second activation after external state
changes must supply fresh output, even within the same session.

- **Claude Code:** native, with the command evaluated on every activation. Retention after
  compaction has a per-skill prefix and a combined budget; older skills may be dropped.
- **Hosts with hooks:** a projection detects activation through the host's tool calls and injects
  the command's output as context. Prefer it only when hook and skill commands run in the same
  execution environment. Where those environments differ, the body rewrite is the default and
  the hook projection requires an explicit author choice:
  - If the host has a dedicated skill tool, an after-tool hook matches that tool and runs on each
    activation.
  - If activation reads `SKILL.md` through a file or shell tool, a before-tool or after-tool hook
    matches a read of that plugin's skill path.
  - Explicit invocation can load a skill without a tool call. A prompt-submitted hook must also
    match the host's invocation form, such as `$name` on Codex, or the report must identify that
    activation gap.
- **Body rewrite:** a projection adds an instruction at the start of the skill body telling the
  agent to run the command on every activation. It is the default where hooks are unavailable or
  run in a different environment from skill commands.

Both projections retain the latest command output in a file and point the agent back to it after
compaction; each activation refreshes it. Their ability to deliver that content requires
evaluation against the real host (§8), including repeated activations with changed state and
behaviour after compaction. They are subject to the projection opt-in gate in §3.

On Codex, a plugin that includes hooks cannot appear in the public plugin directory. Choosing the
hook-based projection therefore requires an explicit author choice for each plugin; its preference
over the body rewrite never makes it a silent default for Codex.

## 6. Hooks

### 6.1 Concepts, not field names

A hook is described by two concepts:

- **Moment:** a point in a session, such as session start, a prompt being submitted, before a tool
  runs, after a tool runs, a permission being requested, before or after compaction, a subagent
  starting or stopping, or the agent stopping.
- **Power:** what a hook may do at that moment.

| Power         | Affects what happens next |
| ------------- | ------------------------- |
| observe       | no                        |
| add context   | no                        |
| block         | yes                       |
| change input  | yes                       |
| ask the user  | yes                       |
| change output | yes                       |

Hosts that share an event name do not necessarily grant the same powers at it. Portability is
decided by the capability grid (§7), never by the name.

### 6.2 Front door and handlers

- The normalizer generates one **front door** per plugin. Each host's generated hooks file calls it
  with the host and the moment. It translates the host's input into the canonical event, runs the
  author's handler, and translates the handler's answer into the host's form. It does dispatch and
  translation, and nothing else by default.
- **Handlers** belong to the author and may be written in any language. The contract is
  language-neutral: the front door starts the handler as a process, passes the canonical event as
  structured input, and reads a canonical answer back. Typed helper packages per language are
  conveniences over that contract.
- The canonical model carries a version, so front door and handlers can change independently.
- The front door lives under the plugin's `hooks/` directory. A top-level `bin/` directory prevents
  a plugin from being installed on some hosts.
- For each plugin and moment, the host receives one entry with the union of tool matchers; the
  front door matches individual hooks. Composition with other plugins and user hooks belongs to the
  host. Handlers requesting `change-input` run sequentially in declaration order, each receiving
  the preceding whole input. Other handlers run concurrently on the final input. After-tool
  `change-output` handlers similarly chain before the other handlers see the final output.
- All answers, including those of rewriters, combine: block takes precedence over ask, then allow.
  A block discards rewrites. Context is joined in declaration order with a blank line. A failure
  applies that hook's policy, is reported, and does not prevent other answers from combining; a
  block from either source wins. A handler requesting both rewriting and blocking is allowed but
  receives a soft `hook-rewrite-block` warning: it judges an intermediate input.

The front door replaces the separately generated payload adapter and Cursor controller shim, which
become parts of it.

### 6.3 Requested power

The source is `hooks/hooks.yaml`, versioned with `version: 1` and a `hooks` mapping in declaration
order. Each hook id names an entry with `moment`, `handler` (a path inside the plugin), `powers`,
and, for tool moments, `tools`. It may have one `fallback`, a value or a map keyed by host id,
`on-failure`, a map keyed by host id, and `timeout`, a positive finite number of seconds,
defaulting to 10. A host absent from a fallback map
has no declared fallback. The fallback applies to the hook as a whole, including when only some
requested powers or matched tools are unavailable.

```yaml
version: 1
hooks:
  guard-shell:
    moment: before-tool
    tools: [shell]
    handler: ./handlers/guard-shell.sh
    powers: [block]
    fallback: required
    on-failure: { codex: allow }
  project-notes:
    moment: session-start
    handler: ./handlers/project-notes.sh
    powers: [add-context]
```

Publish and check in a JSON Schema for version 1 of `hooks/hooks.yaml`; declarations are validated
against it. The schema may list future vocabulary for completion, but slice validation still rejects
unsupported declarations (§6.7).

`hooks/claude.yaml` remains accepted as legacy input with a soft `hook-legacy-source` warning;
the normalizer does not migrate it. Both source files together are a hard
`hook-source-conflict` finding.

Each hook declares the powers its handler needs. The declaration is required, because a handler's
language is the author's choice and its behaviour cannot be inferred. If a handler returns an
answer that uses a power it did not request, the front door rejects the answer and handles it as a
runtime failure under §6.4, including reporting the failure.

### 6.4 Fallback

Each hook declares the build-time substitution for a targeted host that does not grant a requested
power at that moment. These capability fallbacks do not govern handler failures at run time.

| Fallback | Meaning                                                                                                                |
| -------- | ---------------------------------------------------------------------------------------------------------------------- |
| stricter | Substitute a more restrictive power, where one exists.                                                                 |
| weaker   | Substitute a less effective power.                                                                                     |
| late     | Deliver after the fact, under §3's late-delivery rule: through a native event, or through a synthesized moment (§6.5). |
| omit     | Leave the hook out on that host.                                                                                       |
| required | No fallback. The build fails for that host.                                                                            |

An applied fallback appears in that host's report (§4). A substitution delivered through the
host's own events is `native` with `stricter`, `weaker` or `late` as named; a declared fallback is
the opt-in required by §3, so it needs no evaluation. A `late` delivery that relies on a
synthesized moment is a `projection` and stays subject to the evidence gate (§6.5). `omit` is
reported as `unavailable` with `omitted`.

- For hooks requesting only **observe** and **add context**, the default is `late` where delivery
  is possible under §3's late-delivery rule and `omit` otherwise, with a warning.
- For powers that **affect what happens next**, there is **no default**. If a plugin targets a host
  that cannot grant the power, the build fails for that host until the author states a fallback.

A `late` default through a native event is `native` and needs no evaluation. Through a synthesized
moment, `late` is possible only where that moment is enabled under §3, by a passed evaluation or
the author's opt-in; otherwise the default is `omit`, with a warning.

One substitution is applied by the front door regardless of fallback, because the alternative is
unsafe: on a host where answering "ask the user" at a moment causes the action to proceed, the
front door never emits it. The hook's declared fallback decides what is emitted instead.

**Runtime failures.** If a handler crashes, times out, or produces an invalid answer, and any of
the hook's requested powers affects what happens next, the front door blocks the action whenever
the host can block at that moment. When the host cannot block, the author must explicitly choose
a runtime failure policy for that hook, host and moment, such as allowing the action and reporting
the failure. Without a policy, the build fails for that host with a diagnostic naming the hook,
host and moment. At run time the front door applies the chosen policy when blocking is unavailable.
The failure is reported in either case. An answer using an unrequested power is
invalid and follows this same policy; rejecting it must not silently allow a protected action to
proceed. For example, if a handler requesting `block` returns a denial together with unrequested
context, the front door reports the invalid answer and blocks wherever the host can do so.

A front-door failure, including a missing `sh` or `jq` runtime or a host timeout, counts as a case
where the host cannot block if the action proceeds. `on-failure` accepts only `allow`, which
proceeds and reports the failure. It is required for each affected hook and host where the host
cannot block a front-door failure; a blocking Codex before-tool hook therefore needs it. On a host
that can block, `allow` is ignored with a soft `hook-failure-policy-unused` warning. Entries for
untargeted hosts also warn and are ignored. Where a host setting enables blocking, the normalizer
emits it and records the minimum required host version in the hook outcome, with a soft
`hook-host-version-required` warning. Version enforcement is not yet defined (§9).

### 6.5 Synthesized moments

Where a host has no event for a moment, the front door may raise the moment itself, by keeping a
small snapshot in the plugin's data directory and comparing it each time the front door runs.

- Synthesis must satisfy §3's late-delivery rule for the hook's requested powers. An informational
  context update can be delivered this way; a request to block an earlier action cannot.
- A synthesized moment reports sampled net changes between delivered events. Multiple changes can
  coalesce, and a change reversed before the next sample (A → B → A) is invisible. It is reported
  as `projection` with `late` and `weaker` (§4), and is subject to the evidence gate in §3 whatever
  fallback the hook declares.
- Synthesis is an optional layer. A plugin with no hook that needs it carries none of it.

### 6.6 Event mapping

- The **portable core** is the set of moments at which at least two targeted hosts grant some
  power, as recorded in the grid. Native and synthesized availability both count; synthesis remains
  subject to §3's late-delivery rule and projection evaluation gate. A moment need not have a
  native event on both hosts to belong to the core.
- A moment available on only one targeted host is written explicitly as specific to that host,
  passed through there, and reported as available there only.
- Tool-related moments match on tool names, which differ per host. Matchers are written against a
  shared tool vocabulary that the front door translates. Capability checks compare each hook's
  matcher with the grid's tool scope, including any narrower scope for output rewriting (§7).
  Matching an uncovered tool requires the declared fallback, or a build failure where no fallback
  is available. For example, Codex's before-tool event excludes hosted tools such as web search;
  a blocking hook matching those tools cannot rely on that event for coverage.

### 6.7 First slice and diagnostics

The first slice targets Claude Code and Codex. `before-tool` supports `observe`, `add-context` and
`block` through `PreToolUse`; `session-start` supports `observe` and `add-context` through
`SessionStart`. No moments are synthesized in this slice. Recognized moments and powers outside
these combinations, including host-specific moments and `session-start` with `block`, are
rejected as not implemented with hard `hook-declaration-invalid`. This includes `change-input`,
`ask-user` and `change-output`. Tool matchers use `shell`, `file-edit` and
`mcp:<server>/<tool>` and are checked against the grid's tool coverage (§6.6).

The generated front door uses `sh` and `jq`, dispatches handlers, translates payloads, enforces
handler timeouts and composes answers. The version 1 contract passes an event as JSON on stdin:

| Field        | Type                                     | Meaning                                                                     |
| ------------ | ---------------------------------------- | --------------------------------------------------------------------------- |
| `version`    | integer, required                        | Contract version, `1`.                                                      |
| `host`       | string, required                         | Host id from §4.2.                                                          |
| `moment`     | string, required                         | Supported source moment.                                                    |
| `session`    | string, required                         | Opaque session identifier.                                                  |
| `cwd`        | string, required                         | Absolute working directory path.                                            |
| `tool`       | string, before-tool only, required there | Tool name in the shared vocabulary.                                         |
| `nativeTool` | string, before-tool only, required there | Host's own tool name.                                                       |
| `input`      | object, before-tool only, required there | Host's tool input object, passed verbatim; version 1 does not normalize it. |

The answer is a JSON object on stdout. Every field is optional:

| Field      | Type               | Meaning                                                                       |
| ---------- | ------------------ | ----------------------------------------------------------------------------- |
| `decision` | `allow` or `block` | Defaults to `allow`. Neutral `allow` uses no power; `block` requires `block`. |
| `reason`   | string             | Reason accompanying the answer.                                               |
| `context`  | string             | Context to add; a non-empty value requires `add-context`.                     |

For example, an observe-only handler may answer `{}`, a context-only handler may answer
`{"context":"Project notes"}`, and a blocking handler may answer
`{"decision":"block","reason":"Outside the workspace"}`. Unknown answer fields are ignored.
A wrong field type, invalid JSON or use of an unrequested power is a handler failure composed
under §6.4, as are non-zero exit and timeout. Check in a JSON Schema for each of the event and
answer contracts.

The grid records each host's hook invocation deadline (§7). The front door reserves two seconds
of that deadline for startup and output, and each handler gets at most the remaining invocation
budget. The supported budget is the recorded deadline less that two-second margin. An authored
timeout above the supported budget is rejected with hard
`hook-declaration-invalid`, not clamped. The default handler timeout is ten seconds; the remaining
budget still bounds it. An absent deadline means the deadline is unknown.

The normalizer writes `hooks/claude.json` and `hooks/codex.json`, and writes each host manifest's
`hooks` reference to its respective file. It does not write `hooks/hooks.json`, which Claude Code
loads automatically. Claude Code entries with blocking hooks use `onFailure: "block"`.

The first slice has no static context source. When one exists, combined statically known context
exceeding the host limit fails the build. At runtime, accepted contexts are joined in declaration
order with `\n\n`, then the host's per-moment limit is applied to the combined string, including
separators and the marker. Truncation keeps a prefix and reserves space for the marker
`\n[context truncated]`. Count Unicode code points unless the host documents another unit. The
grid records the limit and its unit (§7). The report records the risk of truncation when handlers
share a host limit.

One outcome is recorded per hook and targeted host, with feature `hooks.<moment>` and subject the
hook id, using the implementation and fidelity of §4. An outcome relying on a versioned
failure-blocking setting carries optional `requiredHostVersion: string`, the inclusive minimum host version from
the grid’s `failureBlockingSetting`. It is absent when no versioned setting is required. The same
outcome includes `hook-host-version-required`; the version is informational and is not enforced.

Findings name the affected hook and host where applicable:

| Code                           | Severity | When emitted                                                                                                                                                                                                                                 |
| ------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hook-declaration-invalid`     | hard     | Invalid declaration, unknown moment, power, fallback or host, missing powers, missing or out-of-plugin handler, or a recognized moment or power combination not implemented in the slice, or an authored timeout above the supported budget. |
| `hook-source-conflict`         | hard     | Both hooks source files exist.                                                                                                                                                                                                               |
| `hook-legacy-source`           | soft     | The legacy `hooks/claude.yaml` is used.                                                                                                                                                                                                      |
| `hook-power-unavailable`       | hard     | A requested power or matched tool is unavailable and the applicable fallback is `required`, or an affecting power has no applicable fallback.                                                                                                |
| `hook-fallback-applied`        | soft     | A declared or default fallback is applied; the finding names it.                                                                                                                                                                             |
| `hook-omitted`                 | soft     | A hook is omitted on a host.                                                                                                                                                                                                                 |
| `hook-failure-policy-required` | hard     | An affecting power requires a failure policy for a host and none is declared.                                                                                                                                                                |
| `hook-failure-policy-unused`   | soft     | An `on-failure` entry names an untargeted host or a host that can block; it is ignored.                                                                                                                                                      |
| `hook-failure-unguarded`       | soft     | `on-failure: allow` applies on a host.                                                                                                                                                                                                       |
| `hook-host-version-required`   | soft     | Blocking on failure relies on a host setting available from a minimum version; the finding names that version.                                                                                                                               |
| `hook-rewrite-block`           | soft     | A hook requests both rewriting and blocking.                                                                                                                                                                                                 |
| `hook-context-limit`           | hard     | Static context exceeds the host limit.                                                                                                                                                                                                       |
| `hook-fallback-unused`         | soft     | A fallback entry names an untargeted host or is otherwise unused.                                                                                                                                                                            |

`native-form-refuted` applies when an evaluation contradicts a native mapping (§7).

## 7. The capability grid

The capability grid is the single source of truth for what each host supports. It is data, with a
documented schema and tests, and the transforms read it instead of encoding support decisions
themselves.

- For skill frontmatter: each key entry may carry `honoured`, a boolean stating whether the host
  honours the key’s meaning. `false` drives the warning in §5.3; absence does not assert either
  value.
- For skills: per host, each feature in §5, how it is expressed there, and the host’s retention
  limits for skill content after compaction.
- For skill `activation`: per host, each trigger (implicit activation, explicit invocation, or
  activation after compaction) and the signals it leaves (any of the skill tool, a file read, a
  shell read and the prompt form), or none. The dynamic-context projections in §5.4 detect
  activation through these signals; a trigger that leaves none is an activation gap the report
  identifies.
- For skill `limits`: per host, constraints on skill content beyond retention, for example a size
  cap on a skill body or the description length the host accepts.
- For hooks: per host and moment, the powers granted, whether availability is native or
  synthesized, and the native event or synthesis mechanism that delivers it. Each moment also
  records `blocksOnHandlerFailure`, whether the host blocks the action when the hook command (the
  front door) exits with an error or times out at that moment, and `askProceeds`, whether
  answering "ask the user" there lets the action proceed (the unsafe case in §6.4).
- For each hook moment, optional `invocationDeadline`: a positive finite number of seconds for
  the host's hook invocation deadline, supported by documentation evidence; absence means unknown.
  Optional `contextLimit`: an object `{ amount, unit }`, where `amount` is a positive finite number
  and `unit` is a string naming the host's counting unit, records the per-moment combined context
  limit; absence means no known limit. The fields govern §6.7's budget and context handling.
- For tool-related moments: the tools covered by the event, the tools whose output can be
  rewritten, and any output constraints. An event's presence alone does not establish support for
  every tool matched by a hook (§6.6). Each tool in the after-tool moment's tool scope carries
  `coversFailedCalls`, recording whether the event also delivers that tool's failed calls.
- For MCP servers: per host, each feature a server can ask for (§10), such as a transport or a
  reference the host fills in. A host with no MCP section has nothing recorded.
- For build targets the grid does not cover as hosts (§4.2): known gaps, such as a skill audience
  restriction that Vercel Skills cannot honour because it installs from the authored source.
- Where a fact depends on where a skill lives, such as a project skill compared with a skill
  installed with a plugin, the grid records it separately for each scope.
- Each entry records one or more pieces of evidence, each of one of these kinds:
  - **documentation:** a link to the host's own documentation;
  - **source:** a reference to the host's source code;
  - **observation:** a single live run against the host;
  - **evaluation:** an evaluation under §8, pinned to the host version it ran against and its
    trial count, citing that evaluation's results summary at `evals/results/<n>.md`.

  Entries resting only on documentation, source or observation are marked as unverified until an
  evaluation confirms them. An evaluation verifies only the statement it is attached to. This
  includes a characterisation: an evaluation that measures behaviour rather than passing or
  failing, and verifies when its result is conclusive ([capability grid](../capability-grid.md)).
  A verification holds for later host versions until a run against a later version fails; the grid
  shows the host version each evaluation ran against.

  Every native mapping defaults on while unverified, whatever its evidence. A failing evaluation is
  contradicting evidence: it turns the default off for that native mapping, and the build warns
  wherever the mapping would otherwise have been used. The host is then treated as lacking the
  feature, and the feature's fallback applies. Projections use the evaluation gate in §3 and §8,
  including synthesized moments.

## 8. Evaluations required before defaults are set

Each item is an evaluation against the real host. The opt-in gate applies only to projections that
emulate a feature (§3): until an evaluation passes, the corresponding projection is available only
by author opt-in. Native mappings default on and remain marked unverified in the grid until their
evaluations pass. Evaluating a native mapping does not make it subject to the projection gate, but
a failing evaluation turns its default off (§7). A declared fallback substitution needs no
evaluation (§4). Codex's per-plugin choice for hook-based dynamic context also applies (§5.4).
Each evaluation’s pass criteria, including corpus, sample sizes and thresholds, are fixed in its
manifest under `evals/` before any run. A summary of each evaluation's results is committed at
`evals/results/<n>.md`, where `<n>` is its number in the table below, and grid evidence cites that
path. Outcome records and results summaries name hosts by their ids (§4.2).

| #   | Question                                                                                                                                                                                                                                                                                                                                                      | Hosts                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 1   | Does a generated `agents/openai.yaml` with implicit invocation disabled stop the agent selecting the skill?                                                                                                                                                                                                                                                   | Codex                                   |
| 2   | What happens to native dynamic context after compaction, including output beyond the per-skill prefix and skills exceeding the combined retention budget?                                                                                                                                                                                                     | Claude Code                             |
| 3   | Do dynamic-context projections run on every activation, refresh changed output, and re-surface it after compaction within host retention? Record Chat and Cowork separately. Chat compaction is blocked until a boundary is observable; the Chat projection remains opt-in until it passes. Neither a long conversation nor an API result establishes a pass. | Codex, Claude.ai Chat, Claude.ai Cowork |
| 4   | Does the agent follow a conditional-read table and read the right reference file at the right moment?                                                                                                                                                                                                                                                         | all                                     |
| 5   | Does the description length each host accepts (the Agent Skills format allows 1,024 characters) hold enough triggers for a generated entry-point skill?                                                                                                                                                                                                       | all                                     |
| 6   | When an author chooses the prefixed-skill fallback, how does the prefix affect the agent's selection of the skill? This is a characterisation and sets no default.                                                                                                                                                                                            | Codex, Claude.ai                        |
| 7   | Are skills inside an installed plugin subject to the same frontmatter key restrictions as a standalone upload?                                                                                                                                                                                                                                                | Claude.ai                               |
| 8   | Which hook events fire, and with which powers?                                                                                                                                                                                                                                                                                                                | Claude.ai Cowork                        |
| 9   | How reliably and at what cost do sampled "working directory changed" and "file changed" moments report net changes, including coalesced changes and A → B → A reversals?                                                                                                                                                                                      | Codex                                   |
| 10  | Can a model switch be detected, so that "after model switch" can be synthesized?                                                                                                                                                                                                                                                                              | Codex                                   |
| 11  | How is a failed tool call delivered for each tool type?                                                                                                                                                                                                                                                                                                       | Codex                                   |
| 12  | Are `allowed-tools` and skill arguments honoured?                                                                                                                                                                                                                                                                                                             | Codex, Claude.ai                        |
| 13  | Does a hook reliably fire for implicit activation, explicit invocation and activation after compaction, add context at each point, and have that context used by the agent?                                                                                                                                                                                   | Codex                                   |
| 14  | Does a before-tool front-door denial stop shell, file-edit and MCP tools?                                                                                                                                                                                                                                                                                     | Claude Code, Codex                      |
| 15  | What happens when a before-tool hook command fails or times out? Characterize Claude Code with and without `onFailure: "block"` and Codex, including whether the action proceeds.                                                                                                                                                                             | Claude Code, Codex                      |

## 9. Open questions

- Syntax of the invocation reference marker. It must cover skills and subagents as well as
  commands.
- How hooks should run on Windows and whether a later runtime should replace `sh` and `jq`.
- Record the timeout and concurrency limits encountered by the first slice.
- How to enforce the minimum host version reported for failure blocking.
- Host-specific `moment: codex:Stop` and later moments are outside the first slice.
- Where an author declares skill-level choices other than the agent-only fallback: widen for a
  user-only skill, opting into an unevaluated projection, and the hook-based dynamic-context
  projection.
- Arguments, per-skill model selection, forked execution and path-scoped loading are above the
  floor and not yet modelled.
- Whether a plugin's build writes MCP files per host. Both Claude Code and Codex load `.mcp.json` at
  the plugin's root by default, so one shared file is read by both, in two different ways (§10.3).

## 10. MCP servers

### 10.1 Declaration

A server is declared once, in a form that belongs to no host. `readMcpServers` turns a host's file
into declarations, and `writeMcpServers` turns declarations into a host's file. Converting between two
hosts is a read followed by a write, so both directions use one set of rules. This covers Claude Code
and Codex, and both places a host reads servers from:

| Location | Claude Code                                                 | Codex                                                      |
| -------- | ----------------------------------------------------------- | ---------------------------------------------------------- |
| `plugin` | `mcpServers` in `.mcp.json` or `.claude-plugin/plugin.json` | `mcpServers` in `.mcp.json` or `.codex-plugin/plugin.json` |
| `config` | `mcpServers` in a project's `.mcp.json` or `~/.claude.json` | `mcp_servers` in a project's or the user's `config.toml`   |

The functions take and return parsed content. Reading files, and parsing and writing TOML, is up to the
caller. Reading from one location and writing to the other is allowed; what depends on a plugin, such as
its directory, then has no counterpart and the server is left out.

A server has a transport (`stdio`, `streamable-http`, `sse` or `websocket`), the settings of that
transport, and optionally a tool-call timeout, lists of allowed and denied tools, and whether it is
enabled. A value is plain text or a list of parts, where a part is text or something the host fills
in: an environment variable, a directory or a user setting. Text is never searched for references,
because hosts disagree about whether `${NAME}` is one.

A host's own fields that the declaration does not describe are kept under `extensions.<host>`. They are
written back for that host.

### 10.2 Rules

- Every mapping is fixed. Nothing is guessed, and what has no known mapping is reported.
- A reader follows what the host does with a file, not what the field names suggest. For example,
  `headers` in a file for Codex has no effect there, so it is kept as an unknown field.
- A server that a host cannot run as declared is left out with `mcp-server-omitted`. As with a skill
  (§4.3), leaving it out is the safe direction.
- A restriction that a host cannot apply also leaves the server out. The author can choose
  `restrictionFallback: 'widen'` to keep it without the restriction, which is reported as
  `projection` with `widened` (§4). Restrictions are the lists of allowed and denied tools and Codex's
  `default_tools_approval_mode`, `tools.<tool>.approval_mode` and `omit_tools_from`, where they
  restrict. A disabled server is left out where it cannot be kept disabled, whatever the fallback.
- A difference in behaviour, or a field left out, is `weaker` with a finding for each.
- There is one outcome per valid server and host, with the feature `mcp.server` and the server's name
  as subject.
- Findings never quote a configured value, because it can be a credential.

| Code                      | Severity | When emitted                                                                  |
| ------------------------- | -------- | ----------------------------------------------------------------------------- |
| `mcp-declaration-invalid` | hard     | A server or file cannot be read, or does not work as written on its own host. |
| `mcp-server-omitted`      | soft     | A server is left out of a host.                                               |
| `mcp-server-differs`      | soft     | A server is carried but behaves differently.                                  |
| `mcp-field-dropped`       | soft     | A field has no effect or no counterpart and is left out.                      |
| `mcp-restriction-widened` | soft     | A server is kept without a restriction, as the author chose.                  |

### 10.3 Mapping

| Declaration                         | Claude Code                                        | Codex                                                  |
| ----------------------------------- | -------------------------------------------------- | ------------------------------------------------------ |
| `stdio`                             | `command`, `args`, `env`                           | `command`, `args`, `env`                               |
| `streamable-http`                   | `type: "http"`, `url`                              | `url`                                                  |
| `sse`, `websocket`                  | `type: "sse"`, `type: "ws"`                        | not supported                                          |
| variable passed on under its name   | `env: { "A": "${A}" }`                             | `env_vars: ["A"]`                                      |
| bearer token from a variable        | `Authorization: "Bearer ${A}"`                     | `bearer_token_env_var`                                 |
| other header from a variable        | `"${A}"`, `"${A:-default}"`                        | `env_http_headers`, with the default in `http_headers` |
| variable anywhere else              | `${A}`, `${A:-default}`                            | not supported                                          |
| plugin directory, in a local server | `${CLAUDE_PLUGIN_ROOT}`                            | `cwd: "."` and a relative path; `weaker`               |
| data directory, project directory   | `${CLAUDE_PLUGIN_DATA}`, `${CLAUDE_PROJECT_DIR}`   | not supported                                          |
| user setting                        | `${user_config.KEY}`                               | not supported                                          |
| working directory                   | not supported; paths are written in full, `weaker` | `cwd`                                                  |
| headers from a command              | `headersHelper`                                    | `http_headers_helper`; `weaker`                        |
| tool-call timeout                   | `timeout`, in milliseconds, at least 1000          | `tool_timeout_sec`                                     |
| OAuth client id, callback port      | `oauth.clientId`, `oauth.callbackPort`             | the same                                               |
| OAuth scopes                        | `oauth.scopes`, separated by spaces                | `scopes`, a list                                       |
| disabled; allowed and denied tools  | not supported                                      | `enabled: false`; `enabled_tools`, `disabled_tools`    |

In a user's or project's configuration, the mapping differs in these ways:

- The plugin directory, data directory and user settings do not exist. Claude Code also does not fill in
  `${CLAUDE_PROJECT_DIR}` there. A reader takes these placeholders as Claude Code does: as an ordinary
  variable, or as text.
- A relative `cwd` in `config.toml` is resolved against the session's directory.
- `config.toml` has no `type`, and spells the OAuth fields `client_id` and `callback_port`.

Differences between the hosts that apply to every server, or that no finding reports:

- **Environment.** Claude Code gives a local server the user's whole environment. Codex gives it a few
  basic variables and the ones it lists. This is reported when one host's file is written for the other.
- **Unset variables.** Claude Code passes the text `${A}` on. Codex leaves the variable or header out.
- **Default timeout.** A tool call can take 60 seconds on Codex, and hours on Claude Code.
- **Relative paths.** Only a command, and arguments and variables that start with `./` or `../`
  (also after `name=`), are recognised as paths when a working directory is written out for Claude Code.
- **Withheld credentials.** Claude Code sends some credentials, such as `NPM_TOKEN`, as empty text in
  `url` and `headers`. A server that refers to one is rejected, so that no other host sends it. Only
  the names its documentation lists are known.
- **One plugin file for both hosts.** Codex accepts a plugin's `.mcp.json` written for Claude Code without an error, but
  sends no `headers` and does not fill in `${...}`. A plugin for both needs a file for each.
