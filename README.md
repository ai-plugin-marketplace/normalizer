# @ai-plugin-marketplace/normalizer

Host normalization for AI coding-assistant content.

Each agent host (Claude Code, Codex, Cursor, Gemini CLI, Kiro, Open Plugins, the Vercel Skills
CLI) accepts plugin content in its own shape. This package holds what is known about those
shapes and the code that carries one authored source to each of them:

- **Schemas and validators** for each host's manifests, MCP config, hooks files and frontmatter.
- **Hook transforms** that turn a `hooks/claude.yaml` source into each host's hooks file.
- **Runtime adapters** that generated hooks call: the hook payload adapter, which presents every
  host's hook payload to a handler in one shape, and the Cursor controller shim.
- **Standing instructions**: conversion between `CLAUDE.md` with `.claude/rules/` and `AGENTS.md`.
- **Manifest scaffolds** for a new plugin, per host.
- **Bundlers** for hosts that install a single extension per repository (Gemini, Kiro).

It works on a plugin's own content (a plugin directory, a hooks file, a manifest) and on the
instruction files of a project or a user. It has no knowledge of where plugins live in a repository, how they are discovered, or how a marketplace
registry lists them. [`@ai-plugin-marketplace/core`](https://github.com/ai-plugin-marketplace/tools)
builds that structure on top of this package.

## Install

```sh
pnpm add @ai-plugin-marketplace/normalizer
```

Requires Node.js 20 or later. The package is ESM-only.

## Usage

All exports come from the package root; there are no public subpaths.

```ts
import {
  convertClaudeHooksYamlToCursorJson,
  validateClaudePlugin,
  type Finding,
} from '@ai-plugin-marketplace/normalizer';

// Project a Claude-dialect hooks source onto Cursor's hooks file.
const cursorHooksJson = convertClaudeHooksYamlToCursorJson(hooksYamlSource);

// Check a plugin directory against what Claude Code accepts.
const findings: Finding[] = validateClaudePlugin('/path/to/plugin');
```

To carry a plugin's skills to each host it targets, call `projectPluginForHosts`. It projects the
skill audience declarations (`audience` and `audience-fallback` in `SKILL.md` frontmatter) and the
other frontmatter keys. It writes nothing: it returns the file changes that produce each host's form,
the outcome of each feature per skill and host, and the findings.

```ts
import { projectPluginForHosts } from '@ai-plugin-marketplace/normalizer';

const { hosts, findings } = projectPluginForHosts({
  pluginDir: '/path/to/plugin',
  targets: ['claude', 'codex'],
});

for (const host of hosts) {
  // host.changes: ordered `write`, `remove` and `move` changes, relative to the plugin's root.
  // host.outcomes: how each skill's audience, and each key the host does not keep, is delivered.
  // host.findings: a `hard` finding fails the build for this host; `soft` findings are warnings.
}
```

Outcomes name hosts as the unified model does (`claude-code`, `codex`), not by build target. To map
a target to that name, use `hostForTarget('claude')` (returns `'claude-code'`); it returns
`undefined` for a target the model does not cover yet, such as `cursor` or `vercel`. On those
targets a skill restricted to the user or to the agent is left out with a warning, except on Vercel
Skills, which installs from the authored source and so keeps the skill with a warning instead.

### Standing instructions

`readRules` reads the instruction files of a project or a user from Claude Code's form (`CLAUDE.md`,
`.claude/rules/`) or Codex's (`AGENTS.md`), and `writeRules` writes them in either. Together they
convert in both directions:

```ts
import { readRules, writeRules } from '@ai-plugin-marketplace/normalizer';

const source = readRules({
  host: 'claude',
  scope: 'project', // or 'user', with paths relative to ~/.claude or ~/.codex
  files: { 'CLAUDE.md': claudeMd, '.claude/rules/testing.md': testingMd },
});
const codex = writeRules({ host: 'codex', scope: 'project', rules: source.rules });

// codex.files: { 'AGENTS.md': ... }, the whole text of each file.
// codex.outcomes: how each rule is delivered.
// source.findings, codex.findings: what was left out, or loads differently.
```

Pass the files that instructions import with `@path` too, so that their content can be carried to
Codex. A rule for a pattern Codex cannot express, such as `**/*.ts`, is left out with a warning, unless
you pass `pathsFallback: 'state'` to always load it with a sentence that says which files it is for.
Instructions in `CLAUDE.local.md` are never put in a shared file. The
[specification](docs/specs/unified-model.md#11-standing-instructions) has the full mapping.

These functions read and write no files. Whether to replace or merge with a file that exists is up to
you.

### Skill frontmatter per host

Hosts read different `SKILL.md` frontmatter keys. For Claude Code and Codex, the projection keeps,
relocates or removes each key an author wrote, as the host requires:

| Key                               | Claude Code | Codex                                                                         |
| --------------------------------- | ----------- | ----------------------------------------------------------------------------- |
| `audience`, `audience-fallback`   | removed     | removed                                                                       |
| `disable-model-invocation: true`  | kept        | moved to `agents/openai.yaml` as `policy.allow_implicit_invocation: false`    |
| `disable-model-invocation: false` | kept        | kept; it states the Codex default, and Codex ignores the key                  |
| every other key                   | kept        | kept; Codex reads `name`, `description` and `metadata` and ignores the others |

- An existing `agents/openai.yaml` keeps its other content. Each file is written at most once per
  host, also when the declared audience changes it too.
- `disable-model-invocation` is read as Claude Code reads a boolean field: `yes`, `on` and `1` state
  true, `no`, `off` and `0` state false, in any letter case. Any other value, including another
  spelling of those numbers such as `1.0`, is kept with a warning.
- If the existing `agents/openai.yaml` itself states `policy.allow_implicit_invocation: true`, that
  file is the statement about Codex: it is kept, `disable-model-invocation` is not carried over, and
  a `skill-audience-conflict` warning names both. A declared `audience: user` overrides the file.
- A relocated or removed key is reported as an outcome with the feature `skills.frontmatter` and
  the subject `<skill>#<key>`.
- A key that a host does not accept is removed with a warning (`skill-frontmatter-removed`).
- A key that restricts the skill (`disallowed-tools`, `paths`, `disable-model-invocation`,
  `user-invocable`) is never lost silently:
  - where a host does not accept it, or `agents/openai.yaml` cannot be edited to carry it, the skill
    is left out of that host and the build fails for it with a `hard` finding;
  - where a host keeps the key but does not read it, the restriction does not apply there, and a
    `skill-frontmatter-unenforced` warning says so. On Codex that is `paths`, `disallowed-tools` and
    `user-invocable: false`. A `paths` or `disallowed-tools` key with no value or an empty list
    restricts nothing and is not reported;
  - where a skill also declares an `audience` of `user` or `agent`, the host is built from that
    declaration. An invocation key the host does not read is then not reported when it restricts
    the skill to the declared audience, and is a `skill-audience-conflict` warning when it restricts
    it to the other one (`audience: user` with `user-invocable: false` on Codex).
- No host this package builds for removes a key today.
- For Cursor, Gemini CLI, Kiro, Open Plugins and Vercel Skills, the keys are left as written.

The full public surface is recorded in [`api-report/normalizer.api.md`](api-report/normalizer.api.md).

## Specifications

Source comments cite design specifications as `docs/specs/<name>.md`. Those documents live in the
[tools repository](https://github.com/ai-plugin-marketplace/tools/tree/main/docs/specs), where this
code originated.

## Development

```sh
pnpm install
pnpm run build   # tsc + API Extractor rollup
pnpm run check   # typecheck, API report, lint, tests, knip, formatting
```

Some suites compare the Gemini and Kiro bundlers against a checkout of
[`ai-plugin-marketplace/template`](https://github.com/ai-plugin-marketplace/template). They look
for it beside this repository, or at the path in `AIPM_TEMPLATE_REPO`, and skip with a reason when
it is absent. CI checks the template out at the revision pinned in `.github/template-repo.rev` and
sets `AIPM_REQUIRE_TEMPLATE=1` so a missing checkout fails instead of skipping.

Changes that affect the published package need a changeset: `pnpm changeset`.

## License

MIT

## Validation

Ordinary checks exclude all real-host acceptance suites (`*.uat.test.ts`), including the Cursor UAT.
Set `LIVE_HOST_TESTS=1` only when intentionally running those suites. The private evaluation
harness uses its own independent `EVALS_LIVE=1` execution switch.
