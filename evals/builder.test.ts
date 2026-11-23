/** Consumer isolation requirements. @see https://developers.openai.com/codex/skills.md
 * @see https://code.claude.com/docs/en/env-vars.md */
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  stat,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { buildConsumer } from './builder.js';
import * as runtime from './runtime.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  // Model account home placement entirely in owned temporary directories.
  const home = vi.fn(actual.homedir);
  return { ...actual, homedir: home, userInfo: () => ({ ...actual.userInfo(), homedir: home() }) };
});

const systemHome = homedir();
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.mocked(homedir).mockReturnValue(systemHome);
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'eval-builder-test-'));
  roots.push(root);
  await mkdir(join(root, 'skills/release-notes'), { recursive: true });
  await writeFile(join(root, 'skills/release-notes/SKILL.md'), 'fixture canary');
  return root;
}
it('installs only the selected skills and isolated home, with recorder hooks', async () => {
  const source = await fixture();
  const consumer = await buildConsumer('codex', source);
  roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
  expect(
    await readFile(join(consumer.project, '.agents/skills/release-notes/SKILL.md'), 'utf8'),
  ).toBe('fixture canary');
  expect(consumer.home).not.toBe(process.env['HOME']);
  expect(consumer.hostHome).not.toBe(process.env['CODEX_HOME']);
  const hooks = JSON.parse(await readFile(join(consumer.project, '.codex/hooks.json'), 'utf8')) as {
    hooks: Record<string, unknown>;
  };
  expect(Object.keys(hooks.hooks)).toContain('PermissionRequest');
  expect(Object.keys(hooks.hooks)).toContain('PostToolUse');
});
it('copies Claude plugin content without changing its source', async () => {
  const source = await fixture();
  const consumer = await buildConsumer('claude', source);
  roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
  expect(await readFile(join(consumer.plugin, 'skills/release-notes/SKILL.md'), 'utf8')).toBe(
    'fixture canary',
  );
  expect(await readFile(join(source, 'skills/release-notes/SKILL.md'), 'utf8')).toBe(
    'fixture canary',
  );
});
it('rejects symlinks so fixture contents cannot reach user configuration', async () => {
  const source = await fixture();
  await symlink('/tmp', join(source, 'outside'));
  await expect(buildConsumer('codex', source)).rejects.toThrow(/symlink/);
});
it('allocates a fresh home for each independent trial', async () => {
  const source = await fixture();
  const a = await buildConsumer('codex', source);
  roots.push(a.root);
  const b = await buildConsumer('codex', source);
  roots.push(b.root);
  expect(a.hostHome).not.toBe(b.hostHome);
});
it('installs trial workspace data in the consumer project', async () => {
  const source = await fixture();
  await mkdir(join(source, 'workspace'));
  await writeFile(join(source, 'workspace/filler.txt'), 'fixed pressure');
  const consumer = await buildConsumer('claude', source);
  roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
  expect(await readFile(join(consumer.project, 'filler.txt'), 'utf8')).toBe('fixed pressure');
});

/** Placement fixtures stay outside copied content, so rejection tests cannot fail on fixture shape. */
async function temporaryPlacement(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'eval-temp-placement-'));
  roots.push(root);
  return root;
}

/** TMPDIR is untrusted placement input: ancestor discovery must never reach another checkout. */
it.each(['claude', 'codex'] as const)(
  'refuses %s consumers under an ancestor git directory',
  async (host) => {
    const source = await fixture();
    const checkout = join(await temporaryPlacement(), 'checkout');
    const temp = join(checkout, 'nested/tmp');
    await mkdir(temp, { recursive: true });
    await mkdir(join(checkout, '.git/objects'), { recursive: true });
    await mkdir(join(checkout, '.git/refs/heads'), { recursive: true });
    await writeFile(join(checkout, '.git/HEAD'), 'ref: refs/heads/evaluation\n');
    await writeFile(
      join(checkout, '.git/config'),
      '[core]\nrepositoryformatversion = 0\nbare = false\n',
    );
    vi.stubEnv('TMPDIR', temp);
    const outcome = buildConsumer(host, source).then((consumer) => {
      roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
      return consumer;
    });
    await expect(outcome).rejects.toThrow(/TMPDIR.*git checkout/i);
    expect(await readdir(temp)).toEqual([]);
  },
);

it('refuses a TMPDIR alias into a checkout with a worktree git marker', async () => {
  const source = await fixture();
  const checkout = join(await temporaryPlacement(), 'checkout');
  const temp = join(checkout, 'tmp');
  await mkdir(temp, { recursive: true });
  await writeFile(join(checkout, '.git'), `gitdir: ${join(checkout, '../git-admin')}\n`);
  const alias = join(checkout, '../checkout-alias');
  await symlink(checkout, alias);
  vi.stubEnv('TMPDIR', join(alias, 'tmp'));
  const outcome = buildConsumer('claude', source).then((consumer) => {
    roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
    return consumer;
  });
  await expect(outcome).rejects.toThrow(/TMPDIR.*git checkout/i);
  expect(await readdir(temp)).toEqual([]);
});

it.each(['home', 'descendant', 'symlink alias'])(
  'refuses TMPDIR at the user home %s without touching home configuration',
  async (placement) => {
    const source = await fixture();
    const home = join(await temporaryPlacement(), 'user-home');
    const child = join(home, 'tmp');
    await mkdir(child, { recursive: true });
    const alias = join(home, '../home-alias');
    await symlink(home, alias);
    vi.mocked(homedir).mockReturnValue(home);
    vi.stubEnv(
      'TMPDIR',
      placement === 'home' ? home : placement === 'descendant' ? child : join(alias, 'tmp'),
    );
    const outcome = buildConsumer('claude', source).then((consumer) => {
      roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
      return consumer;
    });
    await expect(outcome).rejects.toThrow(/TMPDIR.*home directory/i);
    expect(await readdir(child)).toEqual([]);
    expect(await readdir(home)).toEqual(['tmp']);
  },
);

it('accepts a TMPDIR alias outside checkout and home ancestry', async () => {
  const source = await fixture();
  const temp = join(await temporaryPlacement(), 'safe-tmp');
  await mkdir(temp);
  const alias = join(temp, '../safe-tmp-alias');
  await symlink(temp, alias);
  vi.stubEnv('TMPDIR', alias);
  const consumer = await buildConsumer('claude', source);
  roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
  expect(consumer.root.startsWith(`${await realpath(temp)}/normalizer-eval-`)).toBe(true);
});

it('allocates separate short shell temp roots for independent Claude trials', async () => {
  const source = await fixture();
  const consumers = [await buildConsumer('claude', source), await buildConsumer('claude', source)];
  for (const consumer of consumers) {
    roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
    expect(consumer.claudeTemp).toEqual(expect.any(String));
    const perUser = join(consumer.claudeTemp ?? '', `claude-${String(process.getuid?.())}`);
    expect(Buffer.byteLength(perUser)).toBeLessThanOrEqual(44);
    expect(await readdir(perUser)).toEqual([]);
    expect((await stat(consumer.claudeTemp ?? '')).mode & 0o777).toBe(0o700);
  }
  expect(consumers[0]?.claudeTemp).not.toBe(consumers[1]?.claudeTemp);
});
it.skipIf(process.platform !== 'darwin')(
  'checks short temp ancestry independently of the caller TMPDIR',
  async () => {
    const source = await fixture();
    vi.mocked(homedir).mockReturnValue(await realpath('/private/tmp'));
    const outcome = buildConsumer('claude', source).then((consumer) => {
      roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
      return consumer;
    });
    await expect(outcome).rejects.toThrow(/home directory/i);
  },
);

it('removes both owned allocations when consumer preparation fails', async () => {
  const source = await fixture();
  const install = vi
    .spyOn(runtime, 'installRuntime')
    .mockRejectedValue(new Error('Synthetic runtime preparation failure'));
  await expect(buildConsumer('claude', source)).rejects.toThrow(
    /Synthetic runtime preparation failure/,
  );
  const consumer = install.mock.calls[0]?.[0];
  if (!consumer?.claudeTemp) {
    throw new Error('Missing prepared shell scratch');
  }
  await expect(stat(consumer.root)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(consumer.claudeTemp)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('removes the short shell directory if canonicalization fails', async () => {
  const source = await fixture();
  const original = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  let allocated = '';
  vi.mocked(realpath).mockImplementation(async (path, ...args) => {
    if (typeof path === 'string' && /\/ne-[^/]+$/.test(path)) {
      allocated = path;
      roots.push(path);
      throw new Error('canonicalization failed');
    }
    return original.realpath(path, ...args);
  });
  await expect(buildConsumer('claude', source)).rejects.toThrow('canonicalization failed');
  expect(allocated).not.toBe('');
  await expect(stat(allocated)).rejects.toMatchObject({ code: 'ENOENT' });
});
