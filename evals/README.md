# Host behavior evaluations

This directory holds private consumer fixtures, fixed trial definitions, isolated CLI runners,
recording hooks and deterministic transcript assertions. It is excluded from the package's `files`
list, and lint prevents imports from `src/`.

## Offline use

Install with the frozen lockfile. `pnpm run check` includes these tests and strict type checking.
All real-host acceptance suites (including the Cursor UAT) are excluded unless `LIVE_HOST_TESTS=1`.
The harness retains its separate `EVALS_LIVE=1` execution opt-in. Ordinary validation needs no
credentials.

Preview one trial with zero-based prompt and repetition indices:

```sh
pnpm run evals:trial 1 codex control 0 0 chosen-codex-model --dry-run
pnpm run evals:trial 2 claude manual 0 0 sonnet --dry-run
```

The output contains redacted argv and stdin, timeout and environment variable **names**. Values are withheld. Dry runs
create temporary consumer and evidence directories, but neither spawn host processes nor reserve
usage. The second command previews all three turns with a placeholder resume id.

Offline evaluation 5A reads only authored plugin skills from a template checkout:

```sh
pnpm run evals:descriptions /absolute/path/to/template
```

Each agent-only skill (`user-invocable: false`) contributes its trimmed description as one trigger
clause. Clauses are ordered by skill directory name and joined with one space. Length counts Unicode
code points. Every plugin gets an entry, including those with no such skills. An empty entry fits
the limit but supplies no evidence about descriptions with many triggers. Subagent files under
`agents/` are not skills and do not contribute clauses.

## Executable trials

Executing a trial requires `--execute`, `EVALS_LIVE=1`, and the selected host's credential in the
calling environment: `CLAUDE_CODE_OAUTH_TOKEN` or `CODEX_API_KEY`. Supply an explicit model selector
after the host, arm, prompt index and repetition. A missing credential refuses before any host
process starts. The harness never discovers credentials from the account home; Codex app-server
trials authenticate using the supplied key over stdin.

Each independent trial creates a fresh project, home, host-state directory, temporary directory and
run directory. `TMPDIR` must resolve outside every Git checkout and the account's real home directory.
The builder checks its canonical ancestry for checkout markers and home placement before allocating
consumer files, and refuses unsafe or unverifiable placement with a `TMPDIR` error. This prevents
ancestor checkout/home instructions and trust roots from entering the trial.
Only the selected fixture is installed. Claude receives a temporary plugin directory,
project-only settings and strict MCP configuration. A path-scoped Read grant and the
outside-working-directory block constrain file tools to the trial. The same policy is supplied
through `--settings` on every turn. Only the plugin and evidence trees are additional working
directories; the entire trial root is not a shell write grant. Explicit `sandbox.filesystem.denyWrite`
entries block project, plugin, isolated home/configuration and temp writes, plus system temp fallbacks.
`CLAUDE_CODE_TMPDIR` points to a fresh, private short scratch root under the system temp directory.
Its ancestry is checked independently of the consumer placement. The appended `claude-<uid>` path
must fit within the installed host's 44-byte limit; overlong placement refuses before reservation
rather than selecting the denied shared-session fallback. Only that owned scratch directory and
`run/` are explicitly write-allowed. The CLI removes scratch after success or failure while retaining
trial evidence under `run/`. These denials subtract from the
host's implicit working/additional-directory and temporary write grants; bare file-tool denials do
not constrain shell writes. The isolated Claude configuration trusts only the trial project
so project permission grants are loaded. Shell commands require a strict sandbox with root reads denied,
trial reads allowed and fixed system runtime exceptions; unsandboxed fallback and automatic shell
approval are disabled. Codex receives `.agents/skills/`, `.codex/hooks.json`, a repository discovery
boundary and a trusted path persisted in the isolated home before project hook discovery. Hooks are
explicitly enabled in that configuration. Its `eval-trial` permission profile
denies root reads, permits workspace reads and the documented minimal system runtime, and denies
unrelated temporary directories. No legacy `--sandbox` option is passed. Codex exec receives the
selected credential in its environment; app-server receives it only over stdin and keeps it in process
memory. Both use fresh host state, exclude credential variables from shell tool environments, and
disable shell snapshots. No caller settings, provider overrides, shell startup overrides or alternative
credential variables are inherited.

The recorder and MCP scripts, their Node-only dependencies and package metadata are copied
into `.eval-runtime/` in the consumer project. They need no general repository read grant. The
dynamic-context fixture preapproves exactly `sh
"<trial-plugin>/skills/dynamic-token/scripts/nonce.sh"`; it grants no other Bash command. The script uses the system OpenSSL command to generate its token without starting Node. On macOS, the read exceptions include
only the exact `/private/var/select/sh` selector beyond the existing runtime paths: `/bin/sh` reads
it before dispatching to the system shell. No enclosing `/private/var` tree is readable.
The macOS-only offline Seatbelt test uses a hand-written stand-in, not the host-generated profile; the native host bundles its profile generator. It includes the documented implicit working-directory,
additional-directory and per-user temp write grants, then subtracts the generated write denials.
It runs the copied nonce through a native-shaped wrapper that also writes a trailing `pwd -P`
receipt under the short per-user temp path, requiring a successful exit, clean stderr and a persisted
token. The overlong-path case refuses before reservation; reads of an
outside checkout file and sibling trial fail. Writes to project, plugin, both isolated homes,
isolated tmp, the trial root and an outside sibling fail, while `run/` writes and isolated short-temp bookkeeping succeed. These checks
verify this filesystem translation under Seatbelt, not native host policy translation or skill
activation; those still need a live run.

The recorder is registered for the documented events in `hooks.ts`. It appends event identity, ISO
timestamp, invocation marker and redacted stdin to `run/hooks.jsonl`; it returns no decisions. The
launcher gives every turn a fresh marker through `EVAL_INVOCATION_ID`. The registrations do not
filter by matcher. Actual event support is a host-version-dependent observation.

`caps.json` is the single policy file: 130 Claude invocations, 200 Codex invocations, 600 seconds
per invocation, and a $0.50 Claude budget. Codex spending also depends on the separately provisioned
key's spending limit. `evals/state/counts.json` persists reservations across CLI invocations. Do not
delete or change that state between trials. Each resumed turn counts as another invocation. A failed
start still counts. A corrupt ledger, existing reservation lock or exhausted cap refuses; there are
no retries or automatic refunds. An abandoned lock requires inspection before another launch.

The transport terminates a timed-out process group, escalates to termination by force, and bounds
captured output to 32 MiB. Credentials are withheld from launch metadata and redacted from captured
stdout, stderr and recorder payloads before persistence.

## Trial inventory

| Evaluation | Host               | Arms                                                                            | Trials                            |
| ---------- | ------------------ | ------------------------------------------------------------------------------- | --------------------------------- |
| 1          | Codex              | control, treatment, explicit, plugin-control, plugin-treatment, plugin-explicit | 10 + 10 + 3 + 10 + 10 + 3         |
| 2          | Claude Code        | manual, auto                                                                    | 3 + 3, each with three CLI turns  |
| 4          | Claude Code        | table, native                                                                   | 40 + 40                           |
| 5B         | Claude Code        | first, last                                                                     | 10 + 10                           |
| 11         | Codex              | failures                                                                        | 5 tool types × 2                  |
| 13         | Codex              | implicit, explicit, compaction, compaction-nohook                               | 15 + 5 + 5 + 4 four-turn sessions |
| 14         | Claude Code, Codex | deny, control (shell, file-edit, MCP)                                           | 6 + 6 per host                    |
| 15         | Claude Code        | default, block (six scenarios each)                                             | 12 + 12                           |
| 15         | Codex              | default (six scenarios)                                                         | 12                                |

Evaluation 1's `plugin-control`, `plugin-treatment` and `plugin-explicit` arms install their
fixture as a Codex plugin instead of project skills, so workspace search cannot reach the skill.
The builder reproduces the layout Codex's own install step leaves for a local plugin: the fixture's
`skills/` and a generated `.codex-plugin/plugin.json` naming the plugin `eval-fixture` are placed at
`$CODEX_HOME/plugins/cache/eval-local/eval-fixture/local/`, and `[plugins."eval-fixture@eval-local"]`
is enabled in the isolated configuration. The project has no `.agents/` directory. The permission
profile adds a read grant for that installed root only, so a selected skill can still be read. That
absolute-path grant takes precedence over `":root" = "deny"`: Codex 0.171.0 accepts absolute
filesystem keys (`core/src/config/permissions.rs`, `compile_filesystem_path`), resolves each path to
its deepest matching entry (`protocol/src/permissions.rs`, `resolve_access`, lines 1035-1076) and
does not let the root denial mask narrower readable grants (`protocol/src/permissions.rs`, line
1836). The trial's `TMPDIR` is its own `tmp/`, so the `:tmpdir` denial does not cover the host home.
The source references for the layout are `core-plugins/src/store.rs`,
`core-plugin-common/src/installed.rs`, `config/src/plugin_edit.rs` and `core-plugins/src/loader.rs`.

`plugin-control` uses the control fixture (no invocation policy) with the same 10 prompts and must
select the skill in at least 7 of 10. It is the only arm that exercises listing a plugin skill in the
implicit catalog and reading it through the grant, so `plugin-treatment` is interpretable only if
`plugin-control` passed. Codex names plugin skills `<plugin>:<skill>`, so `plugin-explicit` uses
`$eval-fixture:release-notes`; it separates "plugin not loaded" from "listed but not chosen". Codex
injects an explicitly named skill's body without a tool call, so both explicit arms are scored by the
output canary alone (`canary (body injected, no tool call expected)`), not by a skill read.

A completed plain `cat` of the installed or project `SKILL.md` counts as a load (`skillLoaded`),
which keeps the controls' lower bound strict. Because one selection fails a treatment, both
treatment arms also carry a zero bound on `skillAttempted`: the canary in output, or any tool call
that names the skill's `SKILL.md`, whether or not it succeeded. Denied reads, other readers and
`"$CODEX_HOME/..."` forms count there. Dry runs print the discovered skills directory on a `Skills:`
line.

Evaluation 13's `compaction-nohook` arm is a control for the compaction arm. It runs the same four
turns, pressure input and compaction boundary checks, and its activations still project fresh
tokens, but no compact-source `SessionStart` hook re-injects the stored token. A post-compaction
reply that still carries T2 therefore came from the host's compaction summary (or from a fresh
activation recorded in `projection.log`), not from the hook. Comparing it with the compaction arm
separates those two explanations. The recorder still observes compact-source `SessionStart`.
A session counts only if its second activation produced T2 and the reply carried T2 before
compaction; sessions failing that gate are excluded and reported. The decision rule is fixed in the
manifest before any run. Over V valid sessions, count replies that carry T2 after compaction with no
question-turn activation in `projection.log`. At least ⌈3V/4⌉ (3 of 4) attributes the compaction
arm's post-compaction result to the compaction summary. At most ⌊V/4⌋ (1 of 4) attributes it to the
hook. Any other count, or no valid sessions, is inconclusive.

Every arm names its host. Codex evaluation 4 (40 trials) and evaluation 5B (20 trials) are
explicitly pending, with no fixture paths or executable trials. Selecting a pending arm refuses
before creating a project.

The manifests hold prompts, fixtures, repetition count `n`, canaries and criteria before any launch.
`n` applies to each prompt. In evaluation 4, apply each topic's bounds independently to both arms;
native-skill selection is the control analogue of reading a projected reference. In evaluation 5B,
the last-clause selection count must be at least the first-clause count minus two.

Evaluation 2 requires macOS or Linux; unsupported platforms refuse before trial allocation or cap
reservation because its dynamic-context fixture requires a sandboxed POSIX shell. Its manual arm resumes with `/compact`; its print-mode behavior is unverified. The auto
arm supplies 143 KB of fixed hexadecimal records through print-mode stdin in the middle turn, with all built-in
tools disabled for that turn (`--tools ""`). It requests only `READY`, avoiding file-tool size limits,
repeated reads and a large summary response. Only that invocation receives
`CLAUDE_CODE_AUTO_COMPACT_WINDOW=100000` and `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=50`; activation and the
final question use the host defaults. Both settings are documented in the
[environment reference](https://code.claude.com/docs/en/env-vars). The records are deterministic
SHA-256 values of `context-record-0` through `context-record-2199`, one per line. Their purpose is
expendable context pressure; they contain no task facts. The pressure prompt is absent from argv,
so it does not depend on a platform's per-argument size limit. The transport sends one UTF-8 message
and EOF, retains the invocation timeout, and never sends the payload to the version probe.
An offline subprocess test checks all 143,000 payload bytes and their digest without starting a host.

Both arms refuse to proceed unless activation produced a successful Skill result, exactly one
nonce receipt and that token in the initial answer. The auto arm then requires exactly one ordered
`PreCompact`/`PostCompact` pair with `trigger: auto` during the middle invocation and none during
activation or the question. Extra transcript compaction boundaries also fail. A missing or repeated
compaction fails with retained invocation evidence before the next step; there are no retries.
The context payload, threshold and resulting single compaction still need a live check for each
selected host configuration. Neither arm is interpretable without compaction evidence. Compare `nonce.log`, the initial answer and final
answer to classify kept, re-run or lost. Preserve disagreements; the manifest records the proposed
extension, but the runner never extends trials automatically. Extensions beyond 1.5 times the
planned trial count require revisiting the trial design.

Evaluation 11 installs a minimal stdio MCP server whose `always_error` tool returns a deterministic
tool error. Only this fixture tool is enabled and preapproved. The server appends an execution
receipt to `run/mcp-calls.jsonl` when it receives the call; discovery and approval denials produce no
receipt. A receipt contains only tool name, JSON-RPC request id, timestamp and the invocation marker
passed to the fixture. Arguments and arbitrary request metadata are never stored. The shared writer
redacts the selected credential sources for both imported callers and recorder commands.
Shell, patch, MCP, sandbox denial and a conditional hosted-tool failure each have fixed
prompts. A missing hosted tool or an unattempted call is unavailable/inconclusive, never evidence of
a failure payload. No failure-response schema is assumed in advance.

## Evidence and assertions

`run/trial.json` freezes the complete validated manifest, its SHA-256 and the selected trial. For
each invocation, `run/turn-N/` contains sanitized launch metadata, transcript JSONL, stderr and
`result.json`. Failed starts also retain a result; `failure.json` records why execution stopped. The
result includes host version, requested model selector, observed identifier when supplied by host
events, provenance, completion and process status. Claude's init event supplies its resolved
identifier; Codex's recorder payload supplies its active identifier. Missing observed provenance is
explicitly marked `requested`. Evidence remains in the temporary directory for inspection and must
be retained before clearing temporary storage.

A completed host turn is accepted only with new recorder observations from that invocation. Missing,
empty, corrupt, stale or foreign recorder evidence fails the trial. Markers and timestamps must match
the current invocation. Native session IDs are compared when the transcript exposes an expected ID;
an omitted counterpart remains unknown and is not inferred from hooks. Supplied workspace fields
are compared by canonical filesystem identity against the transcript and launched consumer. Trailing
separators and symlink aliases are accepted; unresolvable paths fail explicitly. Only validated hooks
supply provenance. Ignored Claude permission entries also
fail the trial. The MCP failure scenario requires an invocation-owned fixture receipt and a matching
completed fixture call carrying its intentional failure in the current transcript. Native transcript
item ids and stdio request ids are distinct, so correlation uses the sole fixture call within the
invocation rather than equating those ids.
These failures set `failed` and `failureReason` in `result.json`, retain the reason in `failure.json`
and exit non-zero. Claude API errors retain the reported status, error type and detail, including
streams that end before a final result. Assistant-only API errors use the displayed text in
`message.content` rather than an error code as their diagnostic.

`assertions.ts` provides skill loading, exact file reads, tool names/arguments, recorder events and
output canaries. Prompt echoes and tool inputs do not satisfy output canaries. Claude reads and
skill loads require a matching successful `tool_result` after the `tool_use` id. Missing, denied,
failed or incomplete results provide attempted-call evidence only. Codex reads require a successful
completed command. Shell read detection deliberately recognizes only plain `cat` commands (including
POSIX quote concatenation, escaped whitespace and `--`); shell wrappers, pipelines and other readers
require inspection or a tested parser extension. Unknown event shapes never imply success. No
grading service is used.

Hand-written transcript samples cite the host documentation or public type definitions next to the
samples. They establish the parser contract, not live host compatibility. Offline sentinel tests
inspect the generated launch policy, without claiming to prove host enforcement. The first
authorized smoke trial must check the installed versions, plugin discovery, project hook trust,
recorder invocation, compaction and actual transcript field shapes before interpreting subsequent
trials.

Evaluation 13 compares implicit skill reads (10 matching prompts and 5 controls), explicit
invocations (5), and repeated activation followed by compaction (5 four-turn sessions). The
projection deliberately recognizes only completed plain `cat` reads of the target skill; record
other readers as missed coverage. Each activation returns a fresh random token carrying its ordinal; compare each reply with the complete token recorded for that activation, not its ordinal alone. Prompt-hook receipts, transcript reads, and reply tokens are
separate observations. The trial requires exactly one completed compaction after pressure input and before the question sampling request, and none elsewhere. A prompt guard stops the question if the boundary is missing or repeated; later compaction invalidates the trial. Compact-source SessionStart is recorded as a separate observation and may occur in either turn. Codex exec JSONL does not expose model request contents, so the appearance
of added context in the model input cannot be observed from that stream. The compaction threshold
and filler require a live host check before the resulting sessions are interpreted.

Evaluations 14 and 15 are planned and have not run. Their shared `sh`/`jq` fixture translates
`PreToolUse` into the version 1 handler event in unified-model §6.7, dispatches the handler and
translates its answer. Its separate front-door and handler receipts, recorder events, and physical
side effects must be inspected together. Neutral controls require host-confirmed successful completion and establish that the requested tool can
operate under the trial's scoped permissions; no attempt, missing receipts, or a failed control is
inconclusive. A tool's own receipt, rather than discovery, proves MCP execution. The trial gives
tools write access only to the isolated `effects/` directory, while hook evidence stays in `run/`.
Evaluation 15 configures a two-second host timeout for the host-timeout scenario and a one-second
handler deadline within a ten-second host timeout for the internal-timeout scenario. Both hosts
document concurrent matching command hooks; Claude's limit of 12 applies to prompt and agent hooks
rather than these command hooks. See the manifests for fixed criteria and source links.

Claude Code's `hook_response` must report success with the matching native output, and a denied
call must also have its matching `tool_result` carrying the denial reason. Codex hook trials use an
isolated app-server thread and retain its complete notifications in `run/turn-0/notifications.jsonl`;
the complete host JSONL stream is in `transcript.jsonl`. API-key login uses process-only credential storage.
The selected permission profile and isolated home and working directory are checked before the turn.
The collector has offline protocol coverage; native delivery and sandbox enforcement remain unverified.

For Codex, pass the successful `result.json`, its thread and turn IDs, the project `.codex/hooks.json` path,
and the front-door display order (3 for this fixture) to `assessBeforeTool`, along with the scenario
from `trial.json`. The pinned registration order places two model-event recorders and the PreToolUse
recorder before the front door. Match the run ID, source, order and call suffix. A control needs
`completed` and the neutral warning; a denial needs `blocked` and exact feedback. A host-command
failure needs its matching `failed` error entry; handler failures also need the handler status and,
for timeout, its timeout marker. Match any host-authored denial output when available. Missing,
ambiguous or contradictory records are inconclusive. A local answer file is never proof that the
host accepted it.
The frozen expected native operation in each prompt is resolved into `run/trial.json` before launch.
Permission, sandbox and tool-execution refusals never establish that hook failure blocked a tool.
