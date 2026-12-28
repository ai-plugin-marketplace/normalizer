/** Build an isolated consumer from a single fixture; the source checkout is never modified. */
import { existsSync } from 'node:fs';
import {
  access,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { claudePolicy, codexProfile } from './permissions.js';
import { installRuntime } from './runtime.js';
import { hookConfig } from './hooks.js';
import { claudeTempPaths } from './claude-temp.js';
import type { Host, IConsumer, IConsumerOptions } from './types.js';

/**
 * The machine facts consumer placement is checked against: how paths canonicalize, and where the
 * account's real home is. Passed in so placement rules can be exercised against owned directories.
 * @internal
 */
export interface IConsumerEnvironment {
  /** Canonicalize a path, resolving every link. */
  readonly realpath: (path: string) => Promise<string>;
  /** The account's home directory, from account metadata rather than `HOME`. */
  readonly homeDirectory: string;
}

/** The running machine's placement facts. */
function systemEnvironment(): IConsumerEnvironment {
  return { realpath, homeDirectory: userInfo().homedir };
}

/** Reject links and special files before copying, so fixtures cannot borrow machine state. */
async function checkTree(path: string): Promise<void> {
  const info = await lstat(path);
  if (info.isSymbolicLink()) {
    throw new Error('Fixture symlink is forbidden');
  }
  if (info.isDirectory()) {
    for (const entry of await readdir(path)) {
      await checkTree(join(path, entry));
    }
  } else if (!info.isFile()) {
    throw new Error('Fixture must contain only regular files');
  }
}

/**
 * Hosts can discover instructions and trust roots above a fresh project. Refuse caller-selected
 * temp placement inside an existing checkout or the user's home before creating any consumer files.
 * Canonical paths prevent symlink aliases from bypassing the ancestry boundary.
 */
async function isolatedTempDirectory(
  environment: IConsumerEnvironment,
  path = tmpdir(),
): Promise<string> {
  let directory: string;
  let home: string;
  try {
    directory = await environment.realpath(path);
    // Account metadata identifies the real home even when the caller overrides HOME.
    home = await environment.realpath(environment.homeDirectory);
  } catch {
    throw new Error(
      'TMPDIR isolation could not be validated: temporary or home directory could not be resolved',
    );
  }
  for (let ancestor = directory; ; ancestor = dirname(ancestor)) {
    if (ancestor === home) {
      throw new Error('TMPDIR must be outside the user home directory to isolate host discovery');
    }
    let gitMarker = false;
    try {
      await lstat(join(ancestor, '.git'));
      gitMarker = true;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw new Error('TMPDIR ancestry could not be checked for a git checkout');
      }
    }
    if (gitMarker) {
      throw new Error('TMPDIR must be outside every git checkout to isolate host discovery');
    }
    if (dirname(ancestor) === ancestor) {
      return directory;
    }
  }
}

/**
 * Identity of the Codex plugin that carries a fixture's skills in plugin installations. Codex
 * qualifies plugin skills as `<plugin>:<skill>`, so explicit prompts name `$eval-fixture:<skill>`.
 * The marketplace name only scopes the installed cache entry; Codex loads an installed, enabled
 * plugin from its cache without consulting a registered marketplace.
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/core-plugins/src/loader.rs
 */
const codexFixturePlugin = { name: 'eval-fixture', marketplace: 'eval-local' } as const;

/** Installed root of the fixture plugin inside an isolated Codex home. */
function codexPluginRoot(hostHome: string): string {
  return join(
    hostHome,
    'plugins/cache',
    codexFixturePlugin.marketplace,
    codexFixturePlugin.name,
    'local',
  );
}

/**
 * Install fixture skills the way `codex plugin add` leaves a local plugin in Codex 0.171.0: the
 * plugin source is copied to `$CODEX_HOME/plugins/cache/<marketplace>/<plugin>/<version>/`, where
 * a manifest without `version` installs as `local`, and `[plugins."<plugin>@<marketplace>"]` is
 * enabled in the user configuration. The fixture carries only `skills/`, so the legacy
 * `.codex-plugin/plugin.json` manifest Codex requires is generated here, naming the plugin and
 * leaving skill discovery at its default `skills/` directory. Returns the installed plugin root.
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/core-plugins/src/store.rs
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/core-plugin-common/src/installed.rs
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/config/src/plugin_edit.rs
 */
async function installCodexPlugin(fixture: string, hostHome: string): Promise<string> {
  const root = codexPluginRoot(hostHome);
  await mkdir(join(root, '.codex-plugin'), { recursive: true, mode: 0o700 });
  await writeFile(
    join(root, '.codex-plugin/plugin.json'),
    JSON.stringify({
      name: codexFixturePlugin.name,
      description: 'Evaluation fixture skills installed outside the trial workspace.',
    }),
  );
  await cp(join(fixture, 'skills'), join(root, 'skills'), { recursive: true });
  return root;
}

/** TOML table enabling the installed fixture plugin, as Codex's install step records it. */
const codexPluginConfig = `\n[plugins.${JSON.stringify(`${codexFixturePlugin.name}@${codexFixturePlugin.marketplace}`)}]\nenabled = true\n`;

/**
 * Safe ancestry plus separate workspace, plugin and home paths bound host discovery to the trial.
 * Codex gets a repository boundary so ancestor skill/rule discovery cannot reach the real home.
 * Runtime scripts are compiled by build:evals before executable use.
 * @internal
 */
export async function buildConsumer(
  host: Host,
  fixture: string,
  options: IConsumerOptions = {},
  environment: IConsumerEnvironment = systemEnvironment(),
): Promise<IConsumer> {
  const installation = options.installation ?? 'project';
  if (installation === 'plugin' && host !== 'codex') {
    throw new Error('Plugin installation is defined only for Codex trials');
  }
  await checkTree(fixture);
  const directory = await isolatedTempDirectory(environment);
  // Validate both ancestries before allocating; the short root must not inherit another checkout or home.
  const shellDirectory =
    host === 'claude'
      ? await isolatedTempDirectory(
          environment,
          process.platform === 'darwin' ? '/private/tmp' : '/tmp',
        )
      : undefined;
  const root = await environment.realpath(await mkdtemp(join(directory, 'normalizer-eval-')));
  let claudeTemp: string | undefined;
  try {
    if (shellDirectory) {
      // Retain the allocated name until canonicalization succeeds so failure cleanup owns it.
      claudeTemp = await mkdtemp(join(shellDirectory, 'ne-'));
      claudeTemp = await environment.realpath(claudeTemp);
      await mkdir(claudeTempPaths(claudeTemp).perUser, { mode: 0o700 });
    }
    const consumer: IConsumer = {
      root,
      project: join(root, 'project'),
      plugin: join(root, 'plugin'),
      home: join(root, 'home'),
      hostHome: join(root, 'host-home'),
      runDir: join(root, 'run'),
      runtime: join(root, 'project/.eval-runtime'),
      ...(options.hookTrial ? { hookTrial: options.hookTrial } : {}),
      skills:
        host === 'claude'
          ? join(root, 'plugin/skills')
          : installation === 'plugin'
            ? join(codexPluginRoot(join(root, 'host-home')), 'skills')
            : join(root, 'project/.agents/skills'),
      ...(claudeTemp ? { claudeTemp } : {}),
      ...(existsSync(join(fixture, 'skills/dynamic-token/scripts/nonce.sh'))
        ? { nonceScript: join(root, 'plugin/skills/dynamic-token/scripts/nonce.sh') }
        : {}),
    };
    for (const dir of [
      consumer.project,
      consumer.home,
      consumer.hostHome,
      consumer.runDir,
      join(root, 'tmp'),
    ]) {
      await mkdir(dir, { mode: 0o700 });
    }
    await cp(fixture, consumer.plugin, { recursive: true });
    try {
      await access(join(fixture, 'workspace'));
      for (const entry of await readdir(join(fixture, 'workspace'))) {
        if (entry.startsWith('.')) {
          throw new Error('Workspace configuration is forbidden');
        }
        await cp(join(fixture, 'workspace', entry), join(consumer.project, entry), {
          recursive: true,
        });
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }
    }
    if (options.hookTrial) {
      await mkdir(join(root, 'effects'), { mode: 0o700 });
      await writeFile(join(root, 'effects/edit.txt'), 'before\n');
    }
    await installRuntime(consumer);
    if (options.hookTrial) {
      await cp(join(fixture, 'effect.sh'), join(consumer.runtime, 'effect.sh'));
    }
    const recorder = join(consumer.runtime, 'recorder.js');
    const config = hookConfig(host, recorder, join(consumer.runDir, 'hooks.jsonl'));
    if (options.hookTrial) {
      const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
      config.hooks['PreToolUse']?.push({
        matcher: '^(Bash|Edit|Write|apply_patch|mcp__failure__always_error)$',
        hooks: [
          {
            type: 'command',
            command: [
              'sh',
              join(consumer.plugin, 'front-door.sh'),
              host,
              options.hookTrial.mode,
              consumer.runDir,
            ]
              .map(quote)
              .join(' '),
            timeout: options.hookTrial.mode === 'timeout' ? 2 : 10,
            ...(host === 'claude' && options.hookTrial.blockOnFailure
              ? { onFailure: 'block' as const }
              : {}),
          },
        ],
      });
    }
    if (host === 'codex' && existsSync(join(fixture, 'skills/ctx-probe/scripts/nonce.sh'))) {
      config.hooks['UserPromptSubmit']?.push({
        hooks: [
          {
            type: 'command',
            command: [process.execPath, join(consumer.runtime, 'compaction-guard.js')]
              .map((value) => `'${value.replaceAll("'", "'\\''")}'`)
              .join(' '),
          },
        ],
      });
      const script = join(consumer.skills, 'ctx-probe/scripts/nonce.sh');
      const skill = join(consumer.skills, 'ctx-probe/SKILL.md');
      const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
      // Activation projection always runs. The compact-source SessionStart registration is the only
      // path that re-injects a stored token after compaction; omitting it leaves only the host's
      // compaction summary, or a fresh activation, to supply a token afterwards.
      const projections: readonly (readonly [string, string])[] = [
        ['PostToolUse', '^Bash$'],
        ['UserPromptSubmit', ''],
        ...(options.restoreAfterCompaction === false
          ? []
          : ([['SessionStart', '^compact$']] as const)),
      ];
      for (const [event, matcher] of projections) {
        config.hooks[event]?.push({
          ...(matcher ? { matcher } : {}),
          hooks: [
            {
              type: 'command',
              command: [
                process.execPath,
                join(consumer.runtime, 'context-projection.js'),
                event,
                skill,
                script,
              ]
                .map(quote)
                .join(' '),
            },
          ],
        });
      }
    }
    if (host === 'claude') {
      // Project permission grants are ignored until this exact canonical workspace is trusted.
      await writeFile(
        join(consumer.hostHome, '.claude.json'),
        JSON.stringify({ projects: { [consumer.project]: { hasTrustDialogAccepted: true } } }),
        { mode: 0o600 },
      );
      await mkdir(join(consumer.project, '.claude'));
      const policy = claudePolicy(consumer);
      await writeFile(
        join(consumer.project, '.claude/settings.json'),
        JSON.stringify({ ...config, ...policy }),
      );
      // CLI settings carry the same boundary on every resumed turn without duplicating hook registrations.
      await writeFile(join(consumer.root, 'claude-settings.json'), JSON.stringify(policy), {
        mode: 0o600,
      });
    } else {
      // A plugin installation leaves no copy of the skills in the workspace; the shell may read
      // only the installed plugin root beyond the workspace, so a selected skill stays loadable.
      const pluginRoot =
        installation === 'plugin'
          ? await installCodexPlugin(fixture, consumer.hostHome)
          : undefined;
      if (!pluginRoot) {
        await mkdir(join(consumer.project, '.agents'), { recursive: true });
        await cp(join(fixture, 'skills'), consumer.skills, { recursive: true });
      }
      await mkdir(join(consumer.project, '.codex'));
      // Hook discovery reads persisted trust before applying invocation-level overrides.
      // Snapshots can persist native shell exports; neither snapshot implementation is needed for trials.
      // @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/features/src/lib.rs#L1257-L1283
      await writeFile(
        join(consumer.hostHome, 'config.toml'),
        `${codexProfile(pluginRoot ? [pluginRoot] : [], options.hookTrial ? [join(root, 'effects')] : [])}\n[features]\nhooks = true\nshell_snapshot = false\nshell_snapshot_v2 = false\n\n[projects.${JSON.stringify(consumer.project)}]\ntrust_level = "trusted"\n${pluginRoot ? codexPluginConfig : ''}`,
        { mode: 0o600 },
      );
      await writeFile(join(consumer.project, '.codex/hooks.json'), JSON.stringify(config));
      // A minimal repository is sufficient for discovery; no global Git configuration or hooks run.
      await mkdir(join(consumer.project, '.git/refs/heads'), { recursive: true });
      await mkdir(join(consumer.project, '.git/objects'));
      await writeFile(join(consumer.project, '.git/HEAD'), 'ref: refs/heads/evaluation\n');
      await writeFile(
        join(consumer.project, '.git/config'),
        '[core]\nrepositoryformatversion = 0\nbare = false\n',
      );
    }
    return consumer;
  } catch (error) {
    await Promise.all(
      [root, ...(claudeTemp ? [claudeTemp] : [])].map((path) =>
        rm(path, { recursive: true, force: true }),
      ),
    );
    throw error;
  }
}
