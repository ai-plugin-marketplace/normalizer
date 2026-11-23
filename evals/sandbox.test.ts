/** Hand-written Seatbelt stand-in checks the shell boundary without starting a host session.
 * The native host bundles its profile generator, so this is not the profile it generates. */
import { spawnSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { launchPlan } from './runner.js';
import { readLimits } from './caps.js';
import { expect, it } from 'vitest';
import { buildConsumer } from './builder.js';
import { claudePolicy } from './permissions.js';

it.skipIf(process.platform !== 'darwin')(
  'runs dynamic context while denying outside reads and writes',
  async () => {
    const consumer = await buildConsumer(
      'claude',
      new URL('./fixtures/2/dynamic', import.meta.url).pathname,
    );
    const sibling = await buildConsumer(
      'claude',
      new URL('./fixtures/1/control', import.meta.url).pathname,
    );
    try {
      const settings = claudePolicy(consumer);
      const policy = settings.sandbox.filesystem;
      const plan = launchPlan(
        {
          host: 'claude',
          consumer,
          model: 'unused',
          prompt: 'unused',
          dry: true,
          state: join(consumer.root, 'unused-state'),
          limits: await readLimits(),
        },
        {},
      );
      // The real host adds these write roots before applying explicit sandbox denials.
      const requestedPerUser = join(
        plan.env['CLAUDE_CODE_TMPDIR'] ?? '/tmp',
        `claude-${String(userInfo().uid)}`,
      );
      // Model the installed host's short-path fallback before adding its implicit write grant.
      const perUser =
        Buffer.byteLength(requestedPerUser) <= 44
          ? requestedPerUser
          : `/tmp/claude-${String(userInfo().uid)}`;
      const receipt = join(perUser, 'cwd-regression');
      const implicitWrites = [
        consumer.project,
        ...settings.permissions.additionalDirectories,
        perUser,
        '/tmp/claude',
        '/private/tmp/claude',
      ];
      const denyWrites = policy.denyWrite;
      expect(policy.denyRead).toEqual(['/']);
      expect(policy.allowWrite).toEqual([consumer.runDir, consumer.claudeTemp]);
      // Like the host's Seatbelt policy, directory metadata permits path traversal without file access.
      // Literal / is a runtime requirement; it does not grant reads below the filesystem root.
      const profile = `(version 1)
(deny default)
(allow process-exec process-fork signal sysctl-read mach-lookup)
(allow file-read-metadata (vnode-type DIRECTORY))
(allow file-read* (literal "/") ${policy.allowRead
        .map(
          (path) =>
            `(${path === process.execPath || path === '/private/var/select/sh' ? 'literal' : 'subpath'} ${JSON.stringify(path)})`,
        )
        .join(' ')})
(allow file-write* ${[...implicitWrites, ...policy.allowWrite].map((path) => `(subpath ${JSON.stringify(path)})`).join(' ')})
${denyWrites.map((path) => `(deny file-write* (subpath ${JSON.stringify(path)}))`).join('\n')}`;
      const env = {
        PATH: '/usr/bin:/bin',
        HOME: consumer.home,
        RUN: consumer.runDir,
      };
      const nonce = spawnSync(
        '/usr/bin/sandbox-exec',
        [
          '-p',
          `${profile}\n(deny process-exec (literal ${JSON.stringify(process.execPath)}))`,
          '/bin/sh',
          '-c',
          `sh ${JSON.stringify(consumer.nonceScript)} && pwd -P >| ${JSON.stringify(receipt)}`,
        ],
        {
          cwd: consumer.project,
          env,
          encoding: 'utf8',
          timeout: 10000,
        },
      );
      expect(nonce.error).toBeUndefined();
      expect(nonce.status, nonce.stderr).toBe(0);
      expect(nonce.stderr).toBe('');
      expect(nonce.stdout).toMatch(/^CANARY_DYNAMIC_[a-f0-9]{32}\n$/);
      expect(await readFile(join(consumer.runDir, 'nonce.log'), 'utf8')).toBe(nonce.stdout);
      expect(await readFile(receipt, 'utf8')).toBe(`${consumer.project}\n`);
      // A known harmless checkout file tests home denial; no credential file is ever probed.
      const outside = new URL('../package.json', import.meta.url).pathname;
      const checks = `const fs = require('node:fs');
for (const path of ${JSON.stringify([outside, join(sibling.runtime, 'package.json')])}) {
  try { fs.readFileSync(path); process.exit(2); } catch (e) { if (e.code !== 'EPERM' && e.code !== 'EACCES') process.exit(3); }
}
for (const directory of ${JSON.stringify([consumer.project, consumer.plugin, consumer.home, consumer.hostHome, join(consumer.root, 'tmp'), consumer.root, sibling.root])}) {
  try { fs.writeFileSync(require('node:path').join(directory, 'forbidden'), 'x'); process.exit(4); }
  catch (e) { if (e.code !== 'EPERM' && e.code !== 'EACCES') process.exit(5); }
}
fs.writeFileSync(${JSON.stringify(join(consumer.runDir, 'allowed'))}, 'allowed');
console.log('confined');`;
      const denied = spawnSync(
        '/usr/bin/sandbox-exec',
        ['-p', profile, process.execPath, '-e', checks],
        {
          cwd: consumer.project,
          env,
          encoding: 'utf8',
          timeout: 10000,
        },
      );
      expect(denied.status).toBe(0);
      expect(denied.stdout).toBe('confined\n');
      expect(await readFile(join(consumer.runDir, 'allowed'), 'utf8')).toBe('allowed');
    } finally {
      await Promise.all(
        [
          consumer.root,
          sibling.root,
          ...(consumer.claudeTemp ? [consumer.claudeTemp] : []),
          ...(sibling.claudeTemp ? [sibling.claudeTemp] : []),
        ].map((root) => rm(root, { recursive: true, force: true })),
      );
    }
  },
);
