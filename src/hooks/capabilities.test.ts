/** Grid-driven safety and timeout behavior in unified-model sections 6.4 and 6.7. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';
import { loadCapabilityGrid } from '../capability-grid/lookup.js';
import type { Grid } from '../capability-grid/schema.js';
import type { PortableHook } from './declaration.js';
import { projectHooksForHost } from './projection.js';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-capabilities-'));
  fs.mkdirSync(path.join(root, '.codex-plugin'));
  fs.writeFileSync(path.join(root, '.codex-plugin/plugin.json'), '{"name":"test"}');
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
const hook: PortableHook = {
  id: 'guard',
  moment: 'before-tool',
  handler: 'guard',
  powers: ['block'],
  tools: ['shell'],
  timeout: 10,
};
function altered(edit: (grid: Grid) => void): Grid {
  const grid = structuredClone(loadCapabilityGrid());
  edit(grid);
  return grid;
}
function project(grid: Grid, item: PortableHook) {
  return projectHooksForHost(root, 'test', grid, 'codex', [item], ['codex']);
}
it('rejects an authored timeout exceeding the deadline less the margin', () => {
  const grid = altered((g) => {
    const entry = g.hosts.codex.hooks.moments['before-tool'];
    if (entry) entry.invocationDeadline = 8;
  });
  const result = project(grid, { ...hook, timeout: 7, timeoutAuthored: true });
  expect(result.findings).toContainEqual(
    expect.objectContaining({ code: 'hook-declaration-invalid', severity: 'hard' }),
  );
});
it('bounds the default timeout by the documented budget', () => {
  const grid = altered((g) => {
    const entry = g.hosts.codex.hooks.moments['before-tool'];
    if (entry) entry.invocationDeadline = 8;
  });
  const result = project(grid, { ...hook, onFailure: { codex: 'allow' } });
  expect(result.findings.some((finding) => finding.code === 'hook-declaration-invalid')).toBe(
    false,
  );
  const script = result.changes.find(
    (change) => change.kind === 'write' && change.path === 'hooks/front-door',
  );
  expect(script?.kind === 'write' && script.content).toContain('"timeout":6');
});
it('fails a protective hook when grid coverage is missing, unless omission is explicitly chosen', () => {
  const grid = altered((g) => {
    const entry = g.hosts.codex.hooks.moments['before-tool'];
    if (entry?.toolScope) entry.toolScope.covered = [];
  });
  expect(project(grid, hook).findings).toContainEqual(
    expect.objectContaining({ code: 'hook-power-unavailable', severity: 'hard' }),
  );
  const omitted = project(grid, { ...hook, fallback: 'omit' });
  expect(omitted.outcomes[0]).toMatchObject({
    implementation: 'unavailable',
    fidelity: ['omitted'],
  });
  expect(omitted.findings.map((f) => f.code)).toEqual(
    expect.arrayContaining(['hook-fallback-applied', 'hook-omitted']),
  );
});
it('omits an informational hook by default when no delivery is available', () => {
  const grid = altered((g) => {
    delete g.hosts.codex.hooks.moments['session-start'];
  });
  const result = project(grid, {
    ...hook,
    moment: 'session-start',
    tools: [],
    powers: ['observe'],
  });
  expect(result.outcomes[0]).toMatchObject({
    implementation: 'unavailable',
    fidelity: ['omitted'],
  });
  expect(result.findings.map((f) => f.code)).toEqual(
    expect.arrayContaining(['hook-fallback-applied', 'hook-omitted']),
  );
});
it('accepts an authored timeout without recording a budget when the deadline is unknown', () => {
  const grid = altered((g) => {
    const entry = g.hosts.codex.hooks.moments['before-tool'];
    if (entry) delete entry.invocationDeadline;
  });
  const result = project(grid, {
    ...hook,
    timeout: 5000,
    timeoutAuthored: true,
    onFailure: { codex: 'allow' },
  });
  expect(result.findings.some((finding) => finding.code === 'hook-declaration-invalid')).toBe(
    false,
  );
  const script = result.changes.find(
    (change) => change.kind === 'write' && change.path === 'hooks/front-door',
  );
  expect(script?.kind === 'write' && script.content).toContain('"timeout":5000');
});
