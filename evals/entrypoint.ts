/** File identity, rather than URL spelling, determines whether a private script was executed. */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Resolve filesystem aliases used by temporary directories and executable symlinks. @internal */
export function isEntrypoint(moduleUrl: string, entry: string | undefined): boolean {
  return entry !== undefined && fileURLToPath(moduleUrl) === realpathSync(entry);
}
