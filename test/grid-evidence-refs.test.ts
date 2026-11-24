/**
 * Repository-path evidence in the capability grid must resolve. Evaluation evidence cites a
 * committed result summary under `evals/results/`, so a renamed or missing summary would leave a
 * grid statement pointing at nothing. The grid's JSON data files are the source of truth, so this
 * reads them directly rather than through the generated module.
 *
 * @see ../docs/capability-grid.md "Evidence" — an evaluation's `ref` names its result summary,
 *   `evals/results/<n>.md`
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(ROOT, 'src', 'capability-grid', 'data');

/** Every string `ref` anywhere in a parsed grid document, depth first. */
function collectRefs(node: unknown, into: string[]): string[] {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectRefs(item, into);
    }
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'ref' && typeof value === 'string') {
        into.push(value);
      } else {
        collectRefs(value, into);
      }
    }
  }
  return into;
}

/** Each cited `evals/results/` path, with the data file that cites it. */
function citedResultPaths(): { file: string; ref: string }[] {
  return readdirSync(DATA_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .flatMap((file) =>
      collectRefs(JSON.parse(readFileSync(join(DATA_DIR, file), 'utf8')), [])
        .filter((ref) => ref.startsWith('evals/results/'))
        .map((ref) => ({ file, ref })),
    );
}

describe('capability grid evidence refs', () => {
  const cited = citedResultPaths();

  it('cites evaluation result summaries', () => {
    expect(cited.length).toBeGreaterThan(0);
  });

  it.each(cited)('$file cites $ref, which exists', ({ ref }) => {
    expect(ref).toMatch(/^evals\/results\/[^/]+\.md$/);
    expect(existsSync(join(ROOT, ref)), `${ref} is missing`).toBe(true);
  });

  it('cites a result summary for every evaluation evidence item', () => {
    const offenders: string[] = [];
    const visit = (node: unknown, file: string): void => {
      if (Array.isArray(node)) {
        node.forEach((item) => {
          visit(item, file);
        });
      } else if (node !== null && typeof node === 'object') {
        const record = node as Record<string, unknown>;
        if (record['kind'] === 'evaluation') {
          const ref = record['ref'];
          if (typeof ref !== 'string' || !ref.startsWith('evals/results/')) {
            offenders.push(`${file}: ${String(ref)}`);
          }
        }
        Object.values(record).forEach((value) => {
          visit(value, file);
        });
      }
    };
    for (const file of readdirSync(DATA_DIR).filter((name) => name.endsWith('.json'))) {
      visit(JSON.parse(readFileSync(join(DATA_DIR, file), 'utf8')), file);
    }
    expect(offenders).toEqual([]);
  });
});
