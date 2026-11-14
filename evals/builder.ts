/** Build an isolated consumer from a single fixture; the source checkout is never modified. */
import { access, cp, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hookConfig } from './hooks.js';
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
 * Separate workspace, plugin and home paths keep host discovery bounded to this trial.
 * Codex gets a repository boundary so ancestor skill/rule discovery cannot reach the real home.
 * Runtime scripts are compiled by build:evals before executable use.
 * @internal
 */
export async function buildConsumer(host: Host, fixture: string): Promise<IConsumer> {
  await checkTree(fixture);
  const root = await mkdtemp(join(tmpdir(), 'normalizer-eval-'));
  const consumer: IConsumer = {
    root,
    project: join(root, 'project'),
    plugin: join(root, 'plugin'),
    home: join(root, 'home'),
    hostHome: join(root, 'host-home'),
    runDir: join(root, 'run'),
  };
  try {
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
    const recorder = fileURLToPath(new URL('./recorder.js', import.meta.url));
    const config = hookConfig(host, recorder, join(consumer.runDir, 'hooks.jsonl'));
    if (host === 'claude') {
      await mkdir(join(consumer.project, '.claude'));
      await writeFile(join(consumer.project, '.claude/settings.json'), JSON.stringify(config));
    } else {
      await mkdir(join(consumer.project, '.agents'), { recursive: true });
      await cp(join(fixture, 'skills'), join(consumer.project, '.agents/skills'), {
        recursive: true,
      });
      await mkdir(join(consumer.project, '.codex'));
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
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
