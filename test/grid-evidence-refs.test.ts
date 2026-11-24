/**
 * Repository-path evidence in the capability grid must resolve. Evaluation evidence cites a
 * committed result summary under `evals/results/`, so a renamed or missing summary would leave a
 * grid statement pointing at nothing. The grid's JSON data files are the source of truth, so this
 * reads them directly rather than through the generated module.
 *
 * @see ../docs/specs/unified-model.md section 7 — evaluation evidence cites that evaluation's
 *   results summary at `evals/results/<n>.md`
 * @see ../docs/specs/unified-model.md section 8 — each evaluation's results summary lives at
 *   `evals/results/<n>.md`, and grid evidence cites that path
 * @see ../docs/capability-grid.md "Evidence" — an evaluation's `ref` names its result summary
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(ROOT, 'src', 'capability-grid', 'data');

/** One evidence-like object found in a grid data file: its `kind` (if any) and its `ref`. */
interface CitedRef {
  readonly file: string;
  readonly kind: unknown;
  readonly ref: string;
}

/** Every object carrying a string `ref` anywhere in a parsed grid document, depth first. */
function collectRefs(node: unknown, file: string, into: CitedRef[]): CitedRef[] {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectRefs(item, file, into);
    }
  } else if (node !== null && typeof node === 'object') {
    const record = node as Record<string, unknown>;
    const ref = record['ref'];
    if (typeof ref === 'string') {
      into.push({ file, kind: record['kind'], ref });
    }
    for (const value of Object.values(record)) {
      collectRefs(value, file, into);
    }
  }
  return into;
}

/** Every cited ref across all grid data files, in file-name order. */
function allRefs(): CitedRef[] {
  return readdirSync(DATA_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .flatMap((file) =>
      collectRefs(JSON.parse(readFileSync(join(DATA_DIR, file), 'utf8')), file, []),
    );
}

describe('capability grid evidence refs', () => {
  const refs = allRefs();
  const resultRefs = refs.filter(({ ref }) => ref.startsWith('evals/results/'));

  it('cites evaluation result summaries', () => {
    expect(resultRefs.length).toBeGreaterThan(0);
  });

  it.each(resultRefs)('$file cites $ref, which exists', ({ ref }) => {
    expect(ref).toMatch(/^evals\/results\/[^/]+\.md$/);
    expect(existsSync(join(ROOT, ref)), `${ref} is missing`).toBe(true);
  });

  it('cites a result summary for every evaluation evidence item', () => {
    const offenders = refs
      .filter(({ kind, ref }) => kind === 'evaluation' && !ref.startsWith('evals/results/'))
      .map(({ file, ref }) => `${file}: ${ref}`);
    expect(offenders).toEqual([]);
  });
});
