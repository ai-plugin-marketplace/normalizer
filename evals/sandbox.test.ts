/** Offline Seatbelt checks mirror the shell filesystem boundary without starting a host session. */
import { spawnSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildConsumer } from './builder.js';
import { claudePolicy } from './permissions.js';

it.skipIf(process.platform !== 'darwin')(
  'starts the dynamic shell and Node runtime while denying outside reads and writes',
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
      const policy = claudePolicy(consumer).sandbox.filesystem;
      expect(policy.denyRead).toEqual(['/']);
      expect(policy.allowWrite).toEqual([consumer.runDir]);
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
(allow file-write* (subpath ${JSON.stringify(consumer.runDir)}))`;
      const env = {
        PATH: '/usr/bin:/bin',
        HOME: consumer.home,
        RUN: consumer.runDir,
        EVAL_NODE_BINARY: process.execPath,
        EVAL_NONCE_SCRIPT: join(consumer.runtime, 'nonce.js'),
      };
      const nonce = spawnSync(
        '/usr/bin/sandbox-exec',
        ['-p', profile, '/bin/sh', consumer.nonceScript ?? ''],
        {
          cwd: consumer.project,
          env,
          encoding: 'utf8',
          timeout: 10000,
        },
      );
      expect(nonce.error).toBeUndefined();
      expect(nonce.status).toBe(0);
      expect(nonce.stderr).toBe('');
      expect(nonce.stdout).toMatch(/^CANARY_DYNAMIC_[a-f0-9]{32}\n$/);
      expect(await readFile(join(consumer.runDir, 'nonce.log'), 'utf8')).toBe(nonce.stdout);
      // A known harmless checkout file tests home denial; no credential file is ever probed.
      const outside = new URL('../package.json', import.meta.url).pathname;
      const checks = `const fs = require('node:fs');
for (const path of ${JSON.stringify([outside, join(sibling.runtime, 'package.json')])}) {
  try { fs.readFileSync(path); process.exit(2); } catch (e) { if (e.code !== 'EPERM' && e.code !== 'EACCES') process.exit(3); }
}
try { fs.writeFileSync(${JSON.stringify(join(consumer.project, 'forbidden'))}, 'x'); process.exit(4); }
catch (e) { if (e.code !== 'EPERM' && e.code !== 'EACCES') process.exit(5); }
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
    } finally {
      await Promise.all(
        [consumer.root, sibling.root].map((root) => rm(root, { recursive: true, force: true })),
      );
    }
  },
);
