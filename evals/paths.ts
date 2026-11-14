/** Resolve repository assets from either TypeScript sources or the private compiled directory. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The compiled tree lives at evals/dist while fixtures stay beside the sources. @internal */
export const assetRoot = existsSync(fileURLToPath(new URL('./caps.json', import.meta.url)))
  ? fileURLToPath(new URL('./', import.meta.url))
  : fileURLToPath(new URL('../', import.meta.url));
