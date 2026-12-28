/** Durable launch reservations prevent restarts or overlapping processes from exceeding run caps. */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Host, ILimits } from './types.js';
import { assetRoot } from './paths.js';

/** Invalid or truncated ledgers fail closed rather than resetting usage. */
const countsSchema = z
  .object({ claude: z.number().int().nonnegative(), codex: z.number().int().nonnegative() })
  .strict();
/** A configuration may tighten but cannot exceed the approved ceilings. */
const limitsSchema = z
  .object({
    claude: z
      .object({
        cap: z.number().int().positive().max(130),
        timeoutMs: z.number().int().positive().max(600000),
        budgetUsd: z.number().positive().max(0.5),
      })
      .strict(),
    codex: z
      .object({
        cap: z.number().int().positive().max(200),
        timeoutMs: z.number().int().positive().max(600000),
      })
      .strict(),
  })
  .strict();

/**
 * Parse the runtime policy's text, rejecting any limit above its host's approved ceiling.
 * @internal
 */
export function parseLimits(text: string): ILimits {
  return limitsSchema.parse(JSON.parse(text));
}

/** Read the single runtime policy file, shared by dry and executable launches. @internal */
export async function readLimits(): Promise<ILimits> {
  return parseLimits(await readFile(join(assetRoot, 'caps.json'), 'utf8'));
}

/**
 * Reserve before spawning. Failed starts still count; reservations are never refunded.
 * A competing writer or abandoned lock requires inspection and fails without retrying.
 * @internal
 */
export async function reserveRun(state: string, host: Host, cap: number): Promise<void> {
  if (!Number.isSafeInteger(cap) || cap < 1) {
    throw new Error('Invalid run cap');
  }
  await mkdir(state, { recursive: true, mode: 0o700 });
  const lock = join(state, 'counts.lock');
  await mkdir(lock);
  try {
    let counts = { claude: 0, codex: 0 };
    try {
      counts = countsSchema.parse(JSON.parse(await readFile(join(state, 'counts.json'), 'utf8')));
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }
    }
    if (counts[host] >= cap) {
      throw new Error(`${host} run cap reached`);
    }
    counts[host] += 1;
    await writeFile(join(lock, 'next.json'), JSON.stringify(counts), { mode: 0o600 });
    await rename(join(lock, 'next.json'), join(state, 'counts.json'));
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}
