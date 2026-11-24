/** Kiro follows the Agent Plugins manifest layout. @see https://kiro.dev/docs/powers/create/ */
import { describe, expect, it } from 'vitest';
import { INITIAL_PLUGIN_VERSION } from '../scaffold-kit.js';
import { openPluginsManifestSchema } from '../agent-plugins-schemas.js';
import { scaffoldKiroFiles } from './scaffold.js';

describe('scaffoldKiroFiles', () => {
  it('produces a valid root manifest with escaped description', () => {
    const files = scaffoldKiroFiles('my-plugin', { description: 'does: things, and more' });
    expect(files.map((file) => file.path)).toEqual(['plugin.json']);
    const manifest: unknown = JSON.parse(files[0]?.content ?? '');
    expect(openPluginsManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest).toMatchObject({
      name: 'my-plugin',
      version: INITIAL_PLUGIN_VERSION,
      description: 'does: things, and more',
      author: { name: 'TODO: author name' },
      keywords: ['my-plugin'],
    });
  });
});
