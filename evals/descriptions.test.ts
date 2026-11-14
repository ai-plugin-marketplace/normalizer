/** Offline evaluation 5A measures one trigger clause per agent-only skill.
 * @see https://github.com/ai-plugin-marketplace/normalizer/blob/spec-unified-model/docs/specs/unified-model.md#51-audience */
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { measureDescriptions } from './descriptions.js';
it('counts only agent-only skill descriptions and reports overflow by plugin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'eval-description-'));
  try {
    const cases: readonly (readonly [string, string, string])[] = [
      ['hidden', 'false', 'x'.repeat(1030)],
      ['both', 'true', 'ignore me'],
    ];
    for (const [name, audience, description] of cases) {
      await mkdir(join(root, `plugins/example/skills/${name}`), { recursive: true });
      await writeFile(
        join(root, `plugins/example/skills/${name}/SKILL.md`),
        `---\nname: ${name}\nuser-invocable: ${audience}\ndescription: ${description}\n---\nbody`,
      );
    }
    expect(await measureDescriptions(root)).toEqual([
      {
        plugin: 'example',
        skills: ['hidden'],
        description: 'x'.repeat(1030),
        length: 1030,
        overflow: 6,
      },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it('rejects missing descriptions instead of claiming they fit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'eval-description-'));
  try {
    await mkdir(join(root, 'plugins/bad/skills/hidden'), { recursive: true });
    await writeFile(
      join(root, 'plugins/bad/skills/hidden/SKILL.md'),
      '---\nuser-invocable: false\n---\n',
    );
    await expect(measureDescriptions(root)).rejects.toThrow(/description/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
