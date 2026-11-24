/**
 * Keeps `data.generated.ts` in step with the data files in `data/`: one per host, and
 * `targets.json` for the build targets that are not hosts.
 *
 * The package embeds the grid data in a generated module, so that loading needs no file access and
 * survives bundling. The data files stay the source of truth: this test fails when the generated
 * module no longer matches them, and rewrites it when run with `UPDATE_GRID_DATA=1`
 * (`pnpm run fix:grid-data`).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HOST_IDS } from './schema.js';

const GENERATED = new URL('./data.generated.ts', import.meta.url);

/** A data file's text, minified and quoted as a string literal. */
function embedded(file: string): string {
  const raw = readFileSync(new URL(`./data/${file}.json`, import.meta.url), 'utf8');
  return JSON.stringify(JSON.stringify(JSON.parse(raw) as unknown));
}

/** The generated module's text for the current data files. */
function renderDataModule(): string {
  const entries = HOST_IDS.map((host) => `  '${host}': ${embedded(host)},`);
  return [
    '/**',
    ' * The capability grid data, embedded as JSON text.',
    ' *',
    ' * Generated from `data/<host>.json` and `data/targets.json` by `pnpm run fix:grid-data`; do not',
    ' * edit by hand. Each value is parsed and validated by `loadCapabilityGrid`. The values are typed',
    " * as plain strings so that the data's literals stay out of the compiled type graph.",
    ' */',
    "import type { HostId } from './schema.js';",
    '',
    '/** JSON text of each host data file, keyed by host id. */',
    'export const HOST_DATA_JSON: Readonly<Record<HostId, string>> = {',
    ...entries,
    '};',
    '',
    '/** JSON text of the data file for build targets that are not hosts. */',
    '// The annotation keeps the literal type of the JSON text out of the compiled type graph.',
    '// eslint-disable-next-line @typescript-eslint/no-inferrable-types',
    `export const TARGETS_DATA_JSON: string = ${embedded('targets')};`,
    '',
  ].join('\n');
}

describe('data.generated.ts', () => {
  it('matches the host data files', () => {
    const expected = renderDataModule();
    if (process.env['UPDATE_GRID_DATA'] === '1') {
      writeFileSync(GENERATED, expected);
    }
    expect(
      readFileSync(GENERATED, 'utf8') === expected,
      'data.generated.ts is stale; run `pnpm run fix:grid-data`',
    ).toBe(true);
  });
});

it('records Kiro Agent Plugins remote transports as unverified', () => {
  const data = JSON.parse(
    readFileSync(new URL('./data/targets.json', import.meta.url), 'utf8'),
  ) as {
    targets: {
      kiro: { unverified: { feature: string; detail: string; evidence: { ref: string }[] }[] };
    };
  };
  const remote = data.targets.kiro.unverified.find((entry) => entry.feature === 'mcp.remote');
  expect(remote?.detail).toContain('streamable-http');
  expect(remote?.detail).toContain('sse');
  expect(remote?.detail).toContain('stdio');
  expect(
    remote?.evidence.some((entry) => entry.ref === 'https://kiro.dev/docs/powers/create/'),
  ).toBe(true);
});
