/** Host-native policy keeps file tools and local commands inside the trial's owned paths. */
import { join } from 'node:path';
import { claudeTempPaths } from './claude-temp.js';
import type { IConsumer } from './types.js';

/** File-tool policy and shell policy are separate because neither controls the other's reads. @internal */
export interface IClaudePolicy {
  readonly permissions: {
    readonly blockReadsOutsideWorkingDirectories: true;
    readonly blockWritesOutsideWorkingDirectories: true;
    readonly additionalDirectories: readonly string[];
    readonly allow: readonly string[];
    readonly deny: readonly string[];
  };
  readonly sandbox: {
    readonly enabled: true;
    readonly failIfUnavailable: true;
    readonly autoAllowBashIfSandboxed: false;
    readonly allowUnsandboxedCommands: false;
    readonly excludedCommands: readonly string[];
    readonly filesystem: {
      readonly denyRead: readonly string[];
      readonly allowRead: readonly string[];
      readonly allowWrite: readonly string[];
      readonly denyWrite: readonly string[];
    };
  };
}

/**
 * The outside-working-directory block covers file tools, not arbitrary shell writes.
 * A strict shell sandbox also blocks indirect reads by a subprocess. Only fixed runtime
 * dependencies are readable outside the trial; the nonce script is the sole shell preapproval.
 * Additional directories also grant shell writes, so only the plugin and evidence trees are added;
 * explicit write denials subtract the working directory, plugin and all isolated state/temp trees.
 * @see https://code.claude.com/docs/en/permissions.md
 * @see https://code.claude.com/docs/en/sandboxing.md
 * @internal
 */
export function claudePolicy(consumer: IConsumer): IClaudePolicy {
  const literalRoot = Array.from(consumer.root, (char) =>
    '\\*?[]!'.includes(char) ? `\\${char}` : char,
  ).join('');
  return {
    permissions: {
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
      additionalDirectories: [
        consumer.plugin,
        consumer.hookTrial ? join(consumer.root, 'effects') : consumer.runDir,
      ],
      allow: [
        `Read(/${literalRoot}/**)`,
        'Skill',
        ...(consumer.hookTrial
          ? [
              `Bash(sh '${join(consumer.runtime, 'effect.sh').replaceAll("'", "'\\''")}' '${join(consumer.root, 'effects/shell.txt').replaceAll("'", "'\\''")}')`,
              `Edit(/${literalRoot}/effects/edit.txt)`,
              'mcp__failure__always_error',
            ]
          : []),
        ...(consumer.nonceScript ? [`Bash(sh ${JSON.stringify(consumer.nonceScript)})`] : []),
      ],
      deny: [
        ...(consumer.hookTrial
          ? ['Write', `Edit(/${literalRoot}/project/**)`, `Edit(/${literalRoot}/plugin/**)`]
          : ['Edit', 'Write']),
        'NotebookEdit',
        'Cd',
        'Agent',
        'WebFetch',
        'WebSearch',
      ],
    },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: false,
      allowUnsandboxedCommands: false,
      excludedCommands: [],
      filesystem: {
        denyRead: ['/'],
        allowRead: [
          consumer.root,
          '/bin',
          '/usr/bin',
          '/usr/lib',
          '/lib',
          '/lib64',
          '/System/Library',
          // macOS /bin/sh reads this selector before dispatching to the selected system shell.
          ...(process.platform === 'darwin' ? ['/private/var/select/sh'] : []),
          process.execPath,
        ],
        allowWrite: [
          consumer.hookTrial ? join(consumer.root, 'effects') : consumer.runDir,
          claudeTempPaths(consumer.claudeTemp).root,
        ],
        denyWrite: [
          consumer.project,
          consumer.plugin,
          ...(consumer.hookTrial ? [consumer.runDir] : []),
          consumer.home,
          consumer.hostHome,
          join(consumer.root, 'tmp'),
          // The sandbox runtime includes these fallback temp grants even with isolated HOME/TMPDIR.
          '/tmp/claude',
          '/private/tmp/claude',
          // Deny the Unix per-user fallback in both spellings; internal temp files use isolated short scratch instead.
          ...(process.getuid
            ? [
                `/tmp/claude-${String(process.getuid())}`,
                `/private/tmp/claude-${String(process.getuid())}`,
              ]
            : []),
        ],
      },
    },
  };
}

/**
 * A deny-root profile restricts command reads as well as writes. No legacy sandbox setting may
 * accompany it: those settings select the older policy system instead of this profile.
 * System runtime exceptions come from Codex's documented :minimal set; temporary siblings stay denied.
 * `readRoots` are absolute directories outside the workspace that a trial must still be able to
 * read, such as an installed plugin's root; every other path outside the workspace stays denied.
 * Shell tools must not inherit credentials even when the host authenticates from its environment.
 * @see https://learn.chatgpt.com/docs/permissions.md#file-access-limited-to-workspace
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/protocol/src/config_types.rs
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/features/src/lib.rs
 * @internal
 */
export function codexProfile(
  readRoots: readonly string[] = [],
  writeRoots: readonly string[] = [],
): string {
  return `default_permissions = "eval-trial"

[shell_environment_policy]
ignore_default_excludes = false
exclude = ["*KEY*", "*TOKEN*", "*SECRET*"]

[permissions.eval-trial]
extends = ":read-only"

[permissions.eval-trial.filesystem]
":root" = "deny"
":minimal" = "read"
":tmpdir" = "deny"
":slash_tmp" = "deny"
${readRoots.map((root) => `${JSON.stringify(root)} = "read"\n`).join('')}${writeRoots.map((root) => `${JSON.stringify(root)} = "write"\n`).join('')}
[permissions.eval-trial.filesystem.":workspace_roots"]
"." = "read"

[permissions.eval-trial.network]
enabled = false
`;
}
