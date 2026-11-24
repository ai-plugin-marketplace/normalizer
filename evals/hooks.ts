/** Observe lifecycle events without returning decisions or altering host input. */
import type { Host } from './types.js';

/** Documented host vocabularies; event availability still requires a real-host check.
 * @see https://code.claude.com/docs/en/hooks.md
 * @see https://developers.openai.com/codex/hooks.md
 * @internal */
export const hostEvents: Readonly<Record<Host, readonly string[]>> = {
  claude: [
    'SessionStart',
    'Setup',
    'InstructionsLoaded',
    'UserPromptSubmit',
    'UserPromptExpansion',
    'MessageDisplay',
    'PreToolUse',
    'PermissionRequest',
    'PostToolUse',
    'PostToolUseFailure',
    'PostToolBatch',
    'PermissionDenied',
    'Notification',
    'SubagentStart',
    'SubagentStop',
    'TaskCreated',
    'TaskCompleted',
    'Stop',
    'StopFailure',
    'TeammateIdle',
    'ConfigChange',
    'CwdChanged',
    'DirectoryAdded',
    'FileChanged',
    'WorktreeCreate',
    'WorktreeRemove',
    'PreCompact',
    'PostCompact',
    'PreModelSwitch',
    'PostModelSwitch',
    'SessionEnd',
    'Elicitation',
    'ElicitationResult',
  ],
  codex: [
    'PreToolUse',
    'PermissionRequest',
    'PostToolUse',
    'PreCompact',
    'PostCompact',
    'UserPromptSubmit',
    'SubagentStop',
    'Stop',
    'PreModelRequest',
    'PostModelRequest',
    'Interrupt',
    'SessionStart',
    'SubagentStart',
    'SessionEnd',
  ],
};

/** POSIX command arguments stay literal even when a temporary path contains shell punctuation. @internal */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Recorder registrations contain no matchers, so each event's native matcher vocabulary is irrelevant. @internal */
export function hookConfig(
  host: Host,
  recorder: string,
  log: string,
): {
  hooks: Record<
    string,
    {
      matcher?: string;
      hooks: { type: 'command'; command: string; timeout?: number; onFailure?: 'block' }[];
    }[]
  >;
} {
  return {
    hooks: Object.fromEntries(
      hostEvents[host].map((event) => [
        event,
        [
          {
            hooks: [
              {
                type: 'command',
                command: [process.execPath, recorder, log, event].map(shellQuote).join(' '),
              },
            ],
          },
        ],
      ]),
    ),
  };
}
