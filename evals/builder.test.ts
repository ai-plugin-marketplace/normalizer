/** Consumer isolation requirements. @see https://developers.openai.com/codex/skills.md
 * @see https://code.claude.com/docs/en/env-vars.md */
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { buildConsumer } from './builder.js';

const roots: string[] = [];
afterEach(async () => {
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
  roots.push(consumer.root);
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
  roots.push(consumer.root);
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
  roots.push(consumer.root);
  expect(await readFile(join(consumer.project, 'filler.txt'), 'utf8')).toBe('fixed pressure');
});
