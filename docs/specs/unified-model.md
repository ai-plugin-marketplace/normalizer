# Unified content model and host capabilities

**Status:** Draft
**Spec version:** 0.1.0
**Last updated:** 2026-11-11
**Scope:** How an author states intent once for skills and hooks, how the normalizer carries that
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
  exists, a projection where one is good enough, and an explicit report where neither is true.
- What each host supports is recorded in one tested artifact (§7), not spread across transforms.

## 3. Non-goals and constraints

- **No assumption about the kind of project.** Skills are not presumed to live in software
  projects or version-controlled checkouts. The model has no concept such as "needs a local
  project"; an author who knows a skill only makes sense on some hosts says so by targeting (§4.1).
- **No silent loss of a safeguard.** Where intent is a restriction, the normalizer never relaxes it
  on a host without the author having chosen that outcome (§4.3, §6.4).
- **A projection ships only with evidence.** Every projection that is not the host's native feature
  is backed by an evaluation against the real host before it is enabled by default (§8).
- **Late is not the same as before.** A projection may deliver a moment after the fact only when a
  hook at that moment can do nothing but observe (§6.5).

## 4. Shape of the model

Every feature in the model has the same two parts:

- **Intent:** what the author wants, stated without reference to any host.
- **Fallback:** what should happen on a targeted host that cannot honour the intent.

The normalizer reports one outcome per feature per host:

| Outcome  | Meaning                                                             |
| -------- | ------------------------------------------------------------------- |
| native   | The host has the feature; the normalizer emits its native form.     |
| stricter | A more restrictive substitute is emitted.                           |
| weaker   | A less effective substitute is emitted.                             |
| late     | The moment is delivered after the fact (observe-only moments only). |
| widened  | A restriction was relaxed because the author chose that fallback.   |
| omitted  | The feature is left out of that host's output.                      |

### 4.1 Host targeting

A plugin declares the hosts it targets. A skill may narrow that list. Reports and build failures
are scoped to targeted hosts only.

### 4.2 Hosts

Claude.ai is treated as two hosts, because its chat surface and its Cowork surface support
different things. The initial host set for this model is Claude Code, Codex, Claude.ai Chat and
Claude.ai Cowork; Cursor, Gemini CLI and Kiro are re-expressed against the same model as it lands.

### 4.3 Fallback defaults

- Leaving a **skill** out of a host is the safe direction: the capability is absent. Omission is
  therefore an acceptable default for skills.
- Leaving a **hook that affects what happens next** out of a host is the unsafe direction: a guard
  is gone and nothing says so at run time. Such hooks have no default fallback (§6.4).

## 5. Skills

### 5.1 Audience

Each skill states who may invoke it: **user only**, **agent only**, or **both** (the default).

| Audience   | Claude Code | Codex                                                           | Claude.ai Chat / Cowork |
| ---------- | ----------- | --------------------------------------------------------------- | ----------------------- |
| user only  | native      | native, through a generated `agents/openai.yaml` beside a skill | fallback                |
| agent only | native      | fallback                                                        | fallback                |
| both       | native      | native                                                          | native                  |

**User only, where the host cannot enforce it.** Default fallback: the skill is omitted for that
host and the build warns, naming the skill and the host, so the author can confirm the plugin still
works without it. The author may instead choose **widen**: the skill is emitted as invocable by
both on that host only. The restriction stays enforced on every host that supports it. Stating
audience "both" is a different statement: it relaxes the restriction everywhere.

**Agent only, where the host cannot hide it.** The skill is emitted as a plain reference file, not
a skill. It is reached through a conditional-read table (rows of "when this happens, read this
file") in a skill body:

- in each skill that already references it, when there are any;
- otherwise in one generated entry-point skill for the plugin, whose description carries the
  triggers and whose body is the table.

This relies only on the progressive-disclosure behaviour the Agent Skills specification already
requires of a host. If evaluation shows it to be unreliable on a host, the fallback is to keep the
skill and rename it with a prefix that marks it as not for direct use. Skill names permit only
lowercase letters, digits and single hyphens, up to 64 characters, and must match the directory
name, so the prefix takes the form `agent-only-`.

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

### 5.4 Dynamic context

Intent: the output of a command is part of the skill's content at the moment the skill loads.

- Claude Code: native.
- Elsewhere: a projection in which the command is run once when the skill is first used, its output
  is stored in a file, and the agent is pointed back at that file after the conversation is
  compacted. This is experimental until evaluated (§8), including a check of what the native
  behaviour does after compaction, since that is the behaviour being reproduced.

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
- When several handlers answer the same moment, the most restrictive answer wins.

The front door replaces the separately generated payload adapter and Cursor controller shim, which
become parts of it.

### 6.3 Requested power

Each hook declares the powers its handler needs. The declaration is required, because a handler's
language is the author's choice and its behaviour cannot be inferred. If a handler returns an
answer that uses a power it did not request, the front door treats that as an error and does not
pass the answer to the host.

### 6.4 Fallback

Each hook declares what happens on a targeted host that does not grant a requested power at that
moment.

| Fallback | Meaning                                                |
| -------- | ------------------------------------------------------ |
| stricter | Substitute a more restrictive power, where one exists. |
| weaker   | Substitute a less effective power.                     |
| late     | Deliver after the fact. Valid only under §6.5.         |
| omit     | Leave the hook out on that host.                       |
| required | No fallback. The build fails for that host.            |

- For **observe** and **add context**, the default is `late` where §6.5 allows it and `omit`
  otherwise, with a warning.
- For powers that **affect what happens next**, there is **no default**. If a plugin targets a host
  that cannot grant the power, the build fails for that host until the author states a fallback.

One substitution is applied by the front door regardless of fallback, because the alternative is
unsafe: on a host where answering "ask the user" at a moment causes the action to proceed, the
front door never emits it. The hook's declared fallback decides what is emitted instead.

### 6.5 Synthesized moments

Where a host has no event for a moment, the front door may raise the moment itself, by keeping a
small snapshot in the plugin's data directory and comparing it each time the front door runs.

- This is permitted **only for moments at which a hook can do nothing but observe or add context**.
  A moment at which a hook could have changed the outcome is never synthesized.
- A synthesized moment is `late`: a change made outside the agent is noticed at the next event the
  host does deliver.
- Synthesis is an optional layer. A plugin with no hook that needs it carries none of it.

### 6.6 Event mapping

- The **portable core** is the set of moments at which at least two targeted hosts grant some
  power, as recorded in the grid.
- Any other event is written explicitly as specific to one host, passed through to that host, and
  reported as available there only.
- Tool-related moments match on tool names, which differ per host. Matchers are written against a
  shared tool vocabulary that the front door translates.

## 7. The capability grid

The capability grid is the single source of truth for what each host supports. It is data, with a
documented schema and tests, and the transforms read it instead of encoding support decisions
themselves.

- For skills: per host, each feature in §5 and how it is expressed there.
- For hooks: per host and moment, the powers granted, and the native event that delivers it.
- Each entry records its evidence: a link to the host's own documentation, or an evaluation.
  Entries that rest on documentation alone are marked as unverified until an evaluation confirms
  them.

## 8. Evaluations required before defaults are set

Each item is an evaluation against the real host. Until it passes, the corresponding projection is
available only when an author opts in.

| #   | Question                                                                                                                                                | Hosts            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 1   | Does a generated `agents/openai.yaml` with implicit invocation disabled stop the agent selecting the skill?                                             | Codex            |
| 2   | What does native dynamic context do after compaction? Is the injected output kept, re-run, or lost?                                                     | Claude Code      |
| 3   | Does "run once, store, re-surface after compaction" reproduce that behaviour?                                                                           | Codex, Claude.ai |
| 4   | Does the agent follow a conditional-read table and read the right reference file at the right moment?                                                   | all              |
| 5   | Does the description length each host accepts (the Agent Skills format allows 1,024 characters) hold enough triggers for a generated entry-point skill? | all              |
| 6   | Does a prefixed, not-for-direct-use skill name change how readily the agent selects the skill?                                                          | Codex, Claude.ai |
| 7   | Are skills inside an installed plugin subject to the same frontmatter key restrictions as a standalone upload?                                          | Claude.ai        |
| 8   | Which hook events fire, and with which powers?                                                                                                          | Claude.ai Cowork |
| 9   | Can "working directory changed" and "file changed" be synthesized reliably, and at what cost per event?                                                 | Codex            |
| 10  | Can a model switch be detected, so that "after model switch" can be synthesized?                                                                        | Codex            |
| 11  | How is a failed tool call delivered for each tool type?                                                                                                 | Codex            |
| 12  | Are `allowed-tools` and skill arguments honoured?                                                                                                       | Codex, Claude.ai |

## 9. Open questions

- Syntax of the invocation reference marker. It must cover skills and subagents as well as
  commands.
- How hooks should be run on Windows, and so what form the front door takes there.
- Where requested power and fallback are declared: beside each hook in the hooks source, or in the
  plugin's configuration.
- Arguments, per-skill model selection, forked execution and path-scoped loading are above the
  floor and not yet modelled.
