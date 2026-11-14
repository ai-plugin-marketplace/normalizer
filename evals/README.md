# Host behavior evaluations

This directory holds private consumer fixtures, fixed trial definitions, isolated CLI runners,
recording hooks and deterministic transcript assertions. It is excluded from the package's `files`
list, and lint prevents imports from `src/`.

## Offline use

Install with the frozen lockfile. `pnpm run check` includes these tests and strict type checking.
All real-host acceptance suites (including the Cursor UAT) are excluded unless `LIVE_HOST_TESTS=1`.
The harness retains its separate `EVALS_LIVE=1` execution opt-in. Ordinary validation needs no credentials.

Preview one trial with zero-based prompt and repetition indices:

```sh
pnpm run evals:trial 1 control 0 0 chosen-codex-model --dry-run
pnpm run evals:trial 2 manual 0 0 sonnet --dry-run
```

The output contains argv, timeout and environment variable **names**. Values are withheld. Dry runs
create temporary consumer and evidence directories, but neither spawn host processes nor reserve
usage. The second command previews all three turns with a placeholder resume id.

Offline evaluation 5A reads only authored plugin skills from a template checkout:

```sh
pnpm run evals:descriptions /absolute/path/to/template
```

Each agent-only skill (`user-invocable: false`) contributes its trimmed description as one trigger
clause. Clauses are ordered by skill directory name and joined with one space. Length counts
Unicode code points. Every plugin gets an entry, including those with no such skills. An empty
entry fits the limit but supplies no evidence about descriptions with many triggers. Subagent
files under `agents/` are not skills and do not contribute clauses.

## Executable trials

Executing a trial requires `--execute`, `EVALS_LIVE=1`, and the selected host's credential in the
calling environment: `CLAUDE_CODE_OAUTH_TOKEN` or `CODEX_API_KEY`. Supply an explicit model selector
as the fifth argument. A missing credential refuses before any host process starts. No login or
credential discovery is performed by the harness.

Each independent trial creates a fresh project, home, host-state directory, temporary directory and
run directory. Only the selected fixture is installed. Claude receives a temporary plugin directory,
project-only settings and strict MCP configuration. Codex receives `.agents/skills/`,
`.codex/hooks.json`, a repository discovery boundary and a trusted path scoped to the temporary
project. Its credential store is file-only in the fresh `CODEX_HOME`; it cannot use a saved account.
Only the selected credential and a small explicit environment reach the host. No caller settings,
provider overrides, shell startup overrides or alternative credential variables are inherited.

The recorder is registered for the documented events in `hooks.ts`. It appends event identity,
ISO timestamp and raw stdin to `run/hooks.jsonl`; it returns no decisions. The registrations do
not filter by matcher. Actual event support is a host-version-dependent observation.

`caps.json` is the single policy file: 130 Claude invocations, 160 Codex invocations, 600 seconds per
invocation, and a $0.50 Claude budget. Codex spending also depends on the separately provisioned
key's spending limit. `evals/state/counts.json` persists reservations across CLI invocations. Do not
delete or change that state between trials. Each resumed turn counts as another invocation. A failed
start still counts. A corrupt ledger, existing reservation lock or exhausted cap refuses; there are
no retries or automatic refunds. An abandoned lock requires inspection before another launch.

The transport terminates a timed-out process group, escalates to termination by force, and bounds
captured output to 32 MiB. Credentials are withheld from launch metadata and redacted from captured
stdout, stderr and recorder payloads before persistence.

## Trial inventory

| Evaluation | Host        | Arms                         | Trials                           |
| ---------- | ----------- | ---------------------------- | -------------------------------- |
| 1          | Codex       | control, treatment, explicit | 10 + 10 + 3                      |
| 2          | Claude Code | manual, auto                 | 3 + 3, each with three CLI turns |
| 4          | Claude Code | table, native                | 40 + 40                          |
| 5B         | Claude Code | first, last                  | 10 + 10                          |
| 11         | Codex       | failures                     | 5 tool types × 2                 |

The manifests hold prompts, fixtures, repetition count `n`, canaries and criteria before any launch.
`n` applies to each prompt. In evaluation 4, apply each topic's bounds independently to both arms;
native-skill selection is the control analogue of reading a projected reference. In evaluation 5B,
the last-clause selection count must be at least the first-clause count minus two.

Evaluation 2's manual arm resumes with `/compact`; its print-mode behavior is unverified. The auto
arm sets a low compaction percentage and reads fixed filler. Neither arm is interpretable without
`compact_boundary` or `PostCompact` evidence. Compare `nonce.log`, the initial answer and final
answer to classify kept, re-run or lost. Preserve disagreements; the manifest records the proposed
extension, but the runner never extends trials automatically. Extensions beyond 1.5 times the
planned trial count require revisiting the trial design.

Evaluation 11 installs a minimal stdio MCP server whose `always_error` tool returns a deterministic
tool error. Shell, patch, MCP, sandbox denial and a conditional hosted-tool failure each have fixed
prompts. A missing hosted tool or an unattempted call is unavailable/inconclusive, never evidence of
a failure payload. No failure-response schema is assumed in advance.

## Evidence and assertions

`run/trial.json` freezes the complete validated manifest, its SHA-256 and the selected trial.
For each invocation, `run/turn-N/` contains sanitized launch metadata, transcript JSONL, stderr and
`result.json`. Failed starts also retain a result; `failure.json` records why execution stopped.
The result includes host version, requested model selector, observed identifier when supplied by
host events, provenance, completion and process status. Claude's init event supplies its resolved
identifier; Codex's recorder payload supplies its active identifier. Missing observed provenance is
explicitly marked `requested`. Evidence remains in the temporary directory for inspection and must
be retained before clearing temporary storage.

`assertions.ts` provides skill loading, exact file reads, tool names/arguments, recorder events and
output canaries. Prompt echoes and tool inputs do not satisfy output canaries. Codex reads require
a successful completed command. Shell read detection deliberately recognizes only plain `cat`
commands (including quoted paths and `--`); shell wrappers, pipelines and other readers require
inspection or a tested parser extension. Unknown event shapes never imply success. No grading
service is used.

Hand-written transcript samples cite the host documentation or public type definitions next to the
samples. They establish the parser contract, not live host compatibility. The first authorized smoke
trial must check the installed versions, plugin discovery, project hook trust, recorder invocation,
compaction and actual transcript field shapes before interpreting a full wave.
