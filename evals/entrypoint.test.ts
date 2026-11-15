/** Executable hooks must start even when invoked through filesystem aliases.
 * @see https://nodejs.org/api/fs.html#fsrealpathsyncpath-options
 * @see https://nodejs.org/api/url.html#urlfileurltopathurl-options */
import { realpathSync } from 'node:fs';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { isEntrypoint } from './entrypoint.js';
it('recognizes the executed file through aliases and quoted paths', async () => {
  const root = await mkdtemp(join(tmpdir(), "eval-entry-'quoted-"));
  try {
    const file = join(root, 'script.js');
    const alias = join(root, 'alias.js');
    await writeFile(file, '');
    await symlink(file, alias);
    const moduleUrl = pathToFileURL(realpathSync(file)).href;
    expect(isEntrypoint(moduleUrl, alias)).toBe(true);
    expect(isEntrypoint(moduleUrl, undefined)).toBe(false);
    expect(isEntrypoint(pathToFileURL(join(root, 'other.js')).href, alias)).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
