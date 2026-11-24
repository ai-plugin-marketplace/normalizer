/**
 * A strict applier of host file changes, for tests that check a change list can really be applied.
 *
 * It applies changes exactly as the change vocabulary defines them and rejects everything the
 * vocabulary rules out, so that a transform which returns an unusable list fails its test instead
 * of being helped along by a lenient file system call.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import type { HostFileChange } from '../host-file-change.js';

/**
 * Copies `sourceDir` to `destDir` (links are copied as links) and applies `changes` to the copy, in
 * order. A `write` creates parent directories.
 *
 * @throws If a `remove` names a path that does not exist, a `move` names a destination that exists
 *   or a source that does not, a file is written twice, or a change has an unknown kind.
 */
export function applyHostChanges(
  sourceDir: string,
  destDir: string,
  changes: readonly HostFileChange[],
): void {
  fs.cpSync(sourceDir, destDir, { recursive: true, verbatimSymlinks: true });
  const abs = (rel: string): string => path.join(destDir, ...rel.split('/'));
  const exists = (rel: string): boolean =>
    fs.lstatSync(abs(rel), { throwIfNoEntry: false }) !== undefined;
  const written = new Set<string>();
  for (const change of changes) {
    switch (change.kind) {
      case 'write':
        if (written.has(change.path)) throw new Error(`second write to ${change.path}`);
        written.add(change.path);
        fs.mkdirSync(path.dirname(abs(change.path)), { recursive: true });
        fs.writeFileSync(abs(change.path), change.content, 'utf-8');
        break;
      case 'remove':
        if (!exists(change.path)) throw new Error(`remove of a missing path: ${change.path}`);
        fs.rmSync(abs(change.path), { recursive: true });
        break;
      case 'move':
        if (!exists(change.from)) throw new Error(`move of a missing path: ${change.from}`);
        if (exists(change.to)) throw new Error(`move onto an existing path: ${change.to}`);
        fs.renameSync(abs(change.from), abs(change.to));
        break;
      default:
        throw new Error(`unknown change kind: ${JSON.stringify(change satisfies never)}`);
    }
  }
}
