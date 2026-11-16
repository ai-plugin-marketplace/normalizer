/** Keep shell bookkeeping in trial-owned scratch space without selecting a shared temp fallback. */
import { userInfo } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** The isolated root is writable; the per-user child is where the host writes cwd receipts. @internal */
export interface IClaudeTempPaths {
  readonly root: string;
  readonly perUser: string;
}

/** The host substitutes shared system temp storage when its per-user path exceeds this byte limit. */
const maxPerUserPathBytes = 44;

/** Refuse missing, unsupported or overlong placement before a trial can reserve an invocation. @internal */
export function claudeTempPaths(root: string | undefined, uid = userInfo().uid): IClaudeTempPaths {
  if (!root || !isAbsolute(root) || !Number.isSafeInteger(uid) || uid < 0) {
    throw new Error('Claude shell temp requires an absolute isolated root and a Unix user id');
  }
  const perUser = join(root, `claude-${String(uid)}`);
  if (Buffer.byteLength(perUser) > maxPerUserPathBytes) {
    throw new Error(
      `Claude shell temp exceeds the ${String(maxPerUserPathBytes)}-byte per-user path limit`,
    );
  }
  return { root, perUser };
}
