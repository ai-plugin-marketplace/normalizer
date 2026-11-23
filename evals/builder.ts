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
import type { Host, IConsumer } from './types.js';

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
async function isolatedTempDirectory(path = tmpdir()): Promise<string> {
  let directory: string;
  let home: string;
  try {
    directory = await realpath(path);
    // Account metadata identifies the real home even when the caller overrides HOME.
    home = await realpath(userInfo().homedir);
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
 * Safe ancestry plus separate workspace, plugin and home paths bound host discovery to the trial.
 * Codex gets a repository boundary so ancestor skill/rule discovery cannot reach the real home.
 * Runtime scripts are compiled by build:evals before executable use.
 * @internal
 */
export async function buildConsumer(host: Host, fixture: string): Promise<IConsumer> {
  await checkTree(fixture);
  const directory = await isolatedTempDirectory();
  // Validate both ancestries before allocating; the short root must not inherit another checkout or home.
  const shellDirectory =
    host === 'claude'
      ? await isolatedTempDirectory(process.platform === 'darwin' ? '/private/tmp' : '/tmp')
      : undefined;
  const root = await realpath(await mkdtemp(join(directory, 'normalizer-eval-')));
  let claudeTemp: string | undefined;
  try {
    if (shellDirectory) {
      // Retain the allocated name until canonicalization succeeds so failure cleanup owns it.
      claudeTemp = await mkdtemp(join(shellDirectory, 'ne-'));
      claudeTemp = await realpath(claudeTemp);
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
    await installRuntime(consumer);
    const recorder = join(consumer.runtime, 'recorder.js');
    const config = hookConfig(host, recorder, join(consumer.runDir, 'hooks.jsonl'));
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
      const script = join(consumer.project, '.agents/skills/ctx-probe/scripts/nonce.sh');
      const skill = join(consumer.project, '.agents/skills/ctx-probe/SKILL.md');
      const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
      for (const [event, matcher] of [
        ['PostToolUse', '^Bash$'],
        ['UserPromptSubmit', ''],
        ['SessionStart', '^compact$'],
      ] as const) {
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
      await mkdir(join(consumer.project, '.agents'), { recursive: true });
      await cp(join(fixture, 'skills'), join(consumer.project, '.agents/skills'), {
        recursive: true,
      });
      await mkdir(join(consumer.project, '.codex'));
      // Hook discovery reads persisted trust before applying invocation-level overrides.
      await writeFile(
        join(consumer.hostHome, 'config.toml'),
        `${codexProfile}\n[features]\nhooks = true\n\n[projects.${JSON.stringify(consumer.project)}]\ntrust_level = "trusted"\n`,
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
