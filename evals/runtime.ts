/** Materialize only the fixed hook and MCP runtime dependencies inside a trial. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { isRow } from './assertions.js';
import { assetRoot } from './paths.js';
import type { IConsumer } from './types.js';

/**
 * Runtime scripts never need a broad read grant to the repository or dependency tree.
 * Type checking belongs to the repository gates; the existing compiler toolchain emits these
 * isolated Node-only assets from the same sources in both source tests and compiled CLI use.
 * @internal
 */
export async function installRuntime(consumer: IConsumer): Promise<void> {
  await mkdir(consumer.runtime, { mode: 0o700 });
  for (const name of [
    'recorder',
    'entrypoint',
    'mcp-error',
    'assertions',
    'paths',
    'context-projection',
    'compaction',
    'compaction-guard',
  ]) {
    const source = await readFile(join(assetRoot, `${name}.ts`), 'utf8');
    const compiled = transpileModule(source, {
      compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022 },
    });
    await writeFile(join(consumer.runtime, `${name}.js`), compiled.outputText, { mode: 0o600 });
  }
  const pkg: unknown = JSON.parse(await readFile(join(assetRoot, '../package.json'), 'utf8'));
  if (!isRow(pkg) || typeof pkg['version'] !== 'string') {
    throw new Error('Missing package version');
  }
  await writeFile(
    join(consumer.runtime, 'package.json'),
    JSON.stringify({ type: 'module', version: pkg['version'] }),
    { mode: 0o600 },
  );
  await writeFile(
    join(consumer.runtime, 'caps.json'),
    await readFile(join(assetRoot, 'caps.json')),
    { mode: 0o600 },
  );
}
