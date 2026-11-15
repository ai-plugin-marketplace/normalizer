/** Resolve private assets in source tools, compiled tools and isolated consumer runtimes. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

/** The compiled tree lives at evals/dist while fixtures stay beside the sources. @internal */
export const assetRoot = existsSync(fileURLToPath(new URL('./caps.json', import.meta.url)))
  ? fileURLToPath(new URL('./', import.meta.url))
  : fileURLToPath(new URL('../', import.meta.url));

/** Copied trial runtimes carry their own package metadata and never read outside the trial. @internal */
export const packageFile = existsSync(join(assetRoot, 'package.json'))
  ? join(assetRoot, 'package.json')
  : join(assetRoot, '../package.json');
