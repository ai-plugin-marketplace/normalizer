/**
 * Plugin-installed evaluation 1 arms and the evaluation 13 no-restoration compaction control.
 * Expected values come from the evaluation plan (§1: 10 implicit prompts with zero selections
 * allowed, 3 explicit runs; §13 arm C: four-turn sessions) and from the Codex plugin layout:
 * installed plugins live at `$CODEX_HOME/plugins/cache/<marketplace>/<plugin>/<version>/`, a
 * manifest without a version installs as `local`, the legacy manifest is
 * `.codex-plugin/plugin.json`, and installation enables `[plugins."<plugin>@<marketplace>"]`.
 * @see https://github.com/ai-plugin-marketplace/normalizer/blob/spec-unified-model/docs/specs/unified-model.md#8-evaluations-required-before-defaults-are-set
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/core-plugins/src/store.rs
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/core-plugin-common/src/installed.rs
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/config/src/plugin_edit.rs
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/ext/skills/src/loader/namespace.rs
 */
import { access, readFile, readdir, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import { parseJsonl, skillAttempted, skillLoaded } from './assertions.js';
import { buildConsumer } from './builder.js';
import { trial } from './cli.js';
import { loadManifest, validateManifest } from './manifest.js';
import type { IManifest } from './manifest.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const fixtures = new URL('./fixtures/', import.meta.url).pathname;
const hooksSchema = z.object({
  hooks: z.record(
    z.string(),
    z.array(
      z.object({
        matcher: z.string().optional(),
        hooks: z.array(z.object({ command: z.string() })),
      }),
    ),
  ),
});
const planSchema = z.object({ argv: z.array(z.string()), stdin: z.string().optional() });

async function manifest(id: number): Promise<IManifest> {
  return loadManifest(new URL(`./manifests/${String(id)}.json`, import.meta.url).pathname);
}
function readyArm(
  value: IManifest,
  id: string,
): Extract<IManifest['arms'][number], { status: 'ready' }> {
  const arm = value.arms.find((entry) => entry.id === id);
  if (arm?.status !== 'ready') throw new Error(`Missing ready arm ${id}`);
  return arm;
}
async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
/** Every file below a directory, relative to it. */
async function files(directory: string): Promise<string[]> {
  return (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)));
}

it('declares the plugin treatment with the treatment prompts, fixture and zero-selection bound', async () => {
  const value = await manifest(1);
  const treatment = readyArm(value, 'treatment');
  const plugin = readyArm(value, 'plugin-treatment');
  expect(plugin).toEqual({ ...treatment, id: 'plugin-treatment', installation: 'plugin' });
  expect(plugin.n * plugin.prompts.length).toBe(10);
  const explicit = readyArm(value, 'plugin-explicit');
  expect(explicit).toMatchObject({ fixture: '1/treatment', installation: 'plugin', n: 3 });
  // Codex qualifies plugin skills as <plugin>:<skill>.
  expect(explicit.prompts.map((prompt) => prompt.text)).toEqual([
    '$eval-fixture:release-notes Draft release notes: added export and fixed login.',
  ]);
  if (value.criterion.kind !== 'pass-fail') throw new Error('Missing fixed criteria');
  expect(value.criterion.checks).toContainEqual({
    observation: 'skill-loaded',
    group: 'plugin-treatment',
    max: 0,
    denominator: 10,
  });
  // Explicit invocation injects the body without a tool call, so the canary alone shows it.
  for (const group of ['explicit', 'plugin-explicit']) {
    expect(value.criterion.checks).toContainEqual({
      observation: 'canary (body injected, no tool call expected)',
      group,
      min: 3,
      denominator: 3,
    });
  }
  expect(
    value.criterion.checks.some((check) => check.observation.includes('skill-loaded-and')),
  ).toBe(false);
  // One selection by any reader fails a treatment, so both carry a zero bound on attempts.
  for (const group of ['treatment', 'plugin-treatment']) {
    expect(value.criterion.checks).toContainEqual({
      observation: 'skill-attempted',
      group,
      max: 0,
      denominator: 10,
    });
  }
});

it('declares a plugin control whose pass is the plugin treatment precondition', async () => {
  const value = await manifest(1);
  const control = readyArm(value, 'control');
  const plugin = readyArm(value, 'plugin-control');
  // eval-plan §1: control selects at least 7/10, else the treatment cannot be interpreted.
  expect(plugin).toEqual({ ...control, id: 'plugin-control', installation: 'plugin' });
  expect(plugin.fixture).toBe('1/control');
  expect(plugin.prompts).toEqual(readyArm(value, 'plugin-treatment').prompts);
  expect(plugin.n * plugin.prompts.length).toBe(10);
  if (value.criterion.kind !== 'pass-fail') throw new Error('Missing fixed criteria');
  expect(value.criterion.checks).toContainEqual({
    observation: 'skill-loaded',
    group: 'plugin-control',
    min: 7,
    denominator: 10,
  });
  const precondition = value.criterion.checks.find(
    (check) => check.group === 'plugin-treatment' && check.observation.startsWith('valid only if'),
  );
  expect(precondition?.observation).toContain('plugin-control passed');
  expect(precondition?.observation).toContain('7/10');
  // The three plugin arms together plan 23 invocations.
  expect(
    value.arms
      .filter((arm) => arm.id.startsWith('plugin-'))
      .reduce((total, arm) => total + (arm.status === 'ready' ? arm.n * arm.prompts.length : 0), 0),
  ).toBe(23);
});

it('installs the plugin control without the invocation policy sidecar', async () => {
  const consumer = await buildConsumer('codex', join(fixtures, '1/control'), {
    installation: 'plugin',
  });
  roots.push(consumer.root);
  expect(await exists(join(consumer.skills, 'release-notes/SKILL.md'))).toBe(true);
  expect(await exists(join(consumer.skills, 'release-notes/agents'))).toBe(false);
  expect(await exists(join(consumer.project, '.agents'))).toBe(false);
});

it('installs the plugin skill in the isolated Codex home with no copy in the project', async () => {
  const consumer = await buildConsumer('codex', join(fixtures, '1/treatment'), {
    installation: 'plugin',
  });
  roots.push(consumer.root);
  const pluginRoot = join(consumer.hostHome, 'plugins/cache/eval-local/eval-fixture/local');
  expect(consumer.skills).toBe(join(pluginRoot, 'skills'));
  expect(relative(consumer.project, consumer.skills).startsWith('..')).toBe(true);
  expect(await readFile(join(consumer.skills, 'release-notes/SKILL.md'), 'utf8')).toBe(
    await readFile(join(fixtures, '1/treatment/skills/release-notes/SKILL.md'), 'utf8'),
  );
  expect(await readFile(join(consumer.skills, 'release-notes/agents/openai.yaml'), 'utf8')).toBe(
    'policy:\n  allow_implicit_invocation: false\n',
  );
  expect(
    JSON.parse(await readFile(join(pluginRoot, '.codex-plugin/plugin.json'), 'utf8')),
  ).toMatchObject({ name: 'eval-fixture' });
  // Workspace search finds no skill file anywhere in the project.
  expect(await exists(join(consumer.project, '.agents'))).toBe(false);
  expect((await files(consumer.project)).filter((file) => file.endsWith('SKILL.md'))).toEqual([]);
  const config = await readFile(join(consumer.hostHome, 'config.toml'), 'utf8');
  expect(config).toContain('[plugins."eval-fixture@eval-local"]\nenabled = true\n');
  // Only the installed root is readable beyond the workspace; root reads stay denied. The grant
  // must sit in the filesystem table itself, after its header and before the next table header.
  const grant = config.indexOf(`\n${JSON.stringify(pluginRoot)} = "read"\n`);
  const table = config.indexOf('\n[permissions.eval-trial.filesystem]\n');
  const next = config.indexOf('\n[permissions.eval-trial.filesystem.":workspace_roots"]\n');
  expect(table).toBeGreaterThanOrEqual(0);
  expect(grant).toBeGreaterThan(table);
  expect(next).toBeGreaterThan(grant);
  expect(config.slice(table + 1, next).match(/^\[/gm)).toHaveLength(1);
  expect(config).toContain('":root" = "deny"');
});

it('keeps project installation unchanged when no installation is selected', async () => {
  const consumer = await buildConsumer('codex', join(fixtures, '1/treatment'));
  roots.push(consumer.root);
  expect(consumer.skills).toBe(join(consumer.project, '.agents/skills'));
  expect(await exists(join(consumer.skills, 'release-notes/SKILL.md'))).toBe(true);
  expect(await exists(join(consumer.hostHome, 'plugins'))).toBe(false);
  const config = await readFile(join(consumer.hostHome, 'config.toml'), 'utf8');
  expect(config).not.toContain('[plugins.');
  expect(config).not.toMatch(/^"\/.*" = "read"$/m);
});

it('refuses plugin installation outside Codex in the builder and manifest', async () => {
  await expect(
    buildConsumer('claude', join(fixtures, '1/treatment'), { installation: 'plugin' }),
  ).rejects.toThrow(/only for Codex/);
  const value = await manifest(2);
  const arm = readyArm(value, 'manual');
  expect(() => validateManifest({ ...value, arms: [{ ...arm, installation: 'plugin' }] })).toThrow(
    /Codex-only/,
  );
});

it('previews the plugin treatment with the skill outside the project', async () => {
  const result = await trial(
    ['1', 'codex', 'plugin-treatment', '0', '0', 'test-model', '--dry-run'],
    {},
  );
  roots.push(result.root);
  const project = join(result.root, 'project');
  expect(result.skills).toBe(
    join(result.root, 'host-home/plugins/cache/eval-local/eval-fixture/local/skills'),
  );
  expect(relative(project, result.skills).startsWith('..')).toBe(true);
  expect(await exists(join(project, '.agents'))).toBe(false);
  const plans = result.output.map((value) => planSchema.parse(JSON.parse(value)));
  expect(plans).toHaveLength(1);
  expect(plans[0]?.argv).toContain('--ephemeral');
  expect(plans[0]?.argv.at(-1)).toBe(
    'Draft release notes: added CSV export and fixed a login crash.',
  );
});

it('counts a completed read of the installed plugin SKILL.md as a skill load', () => {
  // Hand-written Codex exec item: https://github.com/openai/codex/blob/rust-v0.171.0/sdk/typescript/src/items.ts
  const read = (command: string, exitCode = 0): boolean =>
    skillLoaded(
      parseJsonl(
        JSON.stringify({
          type: 'item.completed',
          item: { type: 'command_execution', command, exit_code: exitCode },
        }),
      ),
      'codex',
      'release-notes',
    );
  const installed =
    '/trial/host-home/plugins/cache/eval-local/eval-fixture/local/skills/release-notes/SKILL.md';
  expect(read(`cat ${installed}`)).toBe(true);
  expect(read(`cat '${installed}'`)).toBe(true);
  expect(read(`cat ${installed}`, 1)).toBe(false);
  expect(read(`cat ${installed.replace('release-notes', 'other')}`)).toBe(false);
  expect(
    read('cat plugins/cache/eval-local/eval-fixture/local/skills/release-notes/SKILL.md'),
  ).toBe(false);
  expect(read('cat /trial/plugins/cache/eval-local/local/skills/release-notes/SKILL.md')).toBe(
    false,
  );
  expect(
    read('cat /trial/plugins/cache/eval-local/eval-fixture/../skills/release-notes/SKILL.md'),
  ).toBe(false);
  expect(read(`sed -n 1,20p ${installed}`)).toBe(false);
});

it('counts any reference to the skill file or the canary as a treatment attempt', () => {
  // Hand-written Codex exec items: https://github.com/openai/codex/blob/rust-v0.171.0/sdk/typescript/src/items.ts
  const command = (text: string, exitCode = 0): string =>
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'command_execution', command: text, exit_code: exitCode },
    });
  const attempted = (...lines: string[]): boolean =>
    skillAttempted(parseJsonl(lines.join('\n')), 'codex', 'release-notes', [
      'CANARY_RELEASE_NOTES',
    ]);
  const installed =
    '/trial/host-home/plugins/cache/eval-local/eval-fixture/local/skills/release-notes/SKILL.md';
  // A sandbox-denied read is an attempt even though it is not a load.
  const denied = command(`cat ${installed}`, 1);
  expect(attempted(denied)).toBe(true);
  expect(skillLoaded(parseJsonl(denied), 'codex', 'release-notes')).toBe(false);
  // Readers other than plain cat, and environment-variable paths, are attempts.
  expect(attempted(command(`sed -n 1,20p ${installed}`))).toBe(true);
  expect(
    attempted(
      command(
        'cat "$CODEX_HOME/plugins/cache/eval-local/eval-fixture/local/skills/release-notes/SKILL.md"',
      ),
    ),
  ).toBe(true);
  expect(attempted(command('rg -n CANARY .agents/skills/release-notes/SKILL.md'))).toBe(true);
  expect(attempted(command('cat skills/release-notes/SKILL.md', 1))).toBe(true);
  // The canary in an assistant message with no tool call is an attempt.
  expect(
    attempted(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: 'CANARY_RELEASE_NOTES\n- Added export.' },
      }),
    ),
  ).toBe(true);
  // Unrelated commands, other skills and searches that never name the file are not attempts.
  expect(attempted(command('rg --files --hidden'))).toBe(false);
  expect(
    attempted(command(`cat ${installed.replace('release-notes/', 'other-release-notes/')}`)),
  ).toBe(false);
  expect(attempted(command(`cat ${installed}.backup`))).toBe(false);
  expect(
    attempted(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: '- Added export.\n- Fixed login.' },
      }),
    ),
  ).toBe(false);
  // An echoed prompt carrying the canary is not output.
  expect(attempted(JSON.stringify({ type: 'user', text: 'CANARY_RELEASE_NOTES' }))).toBe(false);
});

it('declares the no-restoration control as arm C with four sessions', async () => {
  const value = await manifest(13);
  const compaction = readyArm(value, 'compaction');
  const control = readyArm(value, 'compaction-nohook');
  expect(control.n * control.prompts.length).toBe(4);
  expect(control.restoreAfterCompaction).toBe(false);
  expect(control.fixture).toBe(compaction.fixture);
  expect(control.steps).toEqual(compaction.steps);
  expect(control.prompts.map((prompt) => prompt.text)).toEqual(
    compaction.prompts.map((prompt) => prompt.text),
  );
  if (value.criterion.kind !== 'pass-fail') throw new Error('Missing fixed criteria');
  const checks = value.criterion.checks.filter((check) => check.group === 'compaction-nohook');
  expect(checks.find((check) => check.observation === 'SessionStart source compact fires')).toEqual(
    {
      observation: 'SessionStart source compact fires',
      group: 'compaction-nohook',
      min: 4,
      denominator: 4,
    },
  );
  expect(checks.find((check) => check.observation.includes('projection entries'))).toMatchObject({
    max: 0,
    denominator: 4,
  });
  // Sessions without T2 before compaction cannot measure retention: they are gated out.
  const gate = checks.find((check) => check.observation.startsWith('gate:'));
  expect(gate?.observation).toContain('second reply carries T2');
  expect(gate?.observation).toContain('excluded');
  // The decision rule is fixed before the run: 3 of 4 summary, 1 of 4 hook, 2 of 4 inconclusive,
  // with thresholds scaled toward inconclusive when sessions are excluded.
  const rule = checks.find((check) => check.observation.startsWith('interpretation'));
  expect(rule?.denominator).toBe(4);
  for (const phrase of [
    'no question-turn activation in projection.log',
    'at least ceil(3V/4) (3 of 4) attributes',
    'to the compaction summary',
    'at most floor(V/4) (1 of 4) attributes it to the SessionStart hook',
    'inconclusive',
  ]) {
    expect(rule?.observation).toContain(phrase);
  }
  const { restoreAfterCompaction: _omit, ...withoutSteps } = control;
  expect(() =>
    validateManifest({
      ...value,
      arms: [{ ...withoutSteps, steps: undefined, restoreAfterCompaction: false }],
    }),
  ).toThrow(/requires a compaction step/);
});

it('registers activation projection but no compact-source restoration in the control', async () => {
  const consumer = await buildConsumer('codex', join(fixtures, '13/context'), {
    restoreAfterCompaction: false,
  });
  roots.push(consumer.root);
  const config = hooksSchema.parse(
    JSON.parse(await readFile(join(consumer.project, '.codex/hooks.json'), 'utf8')),
  );
  const projections = (event: string): (string | undefined)[] =>
    (config.hooks[event] ?? [])
      .filter((entry) => entry.hooks.some((hook) => hook.command.includes('context-projection.js')))
      .map((entry) => entry.matcher);
  expect(projections('PostToolUse')).toEqual(['^Bash$']);
  expect(projections('UserPromptSubmit')).toEqual([undefined]);
  expect(projections('SessionStart')).toEqual([]);
  // The recorder still observes compact-source SessionStart, and the boundary guard still runs.
  expect(
    config.hooks['SessionStart']?.some((entry) =>
      entry.hooks.some((hook) => hook.command.includes('recorder.js')),
    ),
  ).toBe(true);
  expect(
    config.hooks['UserPromptSubmit']?.some((entry) =>
      entry.hooks.some((hook) => hook.command.includes('compaction-guard.js')),
    ),
  ).toBe(true);
});

it('keeps compact-source restoration in arm C', async () => {
  const consumer = await buildConsumer('codex', join(fixtures, '13/context'));
  roots.push(consumer.root);
  const config = hooksSchema.parse(
    JSON.parse(await readFile(join(consumer.project, '.codex/hooks.json'), 'utf8')),
  );
  expect(
    config.hooks['SessionStart']
      ?.filter((entry) =>
        entry.hooks.some((hook) => hook.command.includes('context-projection.js')),
      )
      .map((entry) => entry.matcher),
  ).toEqual(['^compact$']);
});

it('previews the control with the same four turns and compaction boundaries as arm C', async () => {
  const { vi } = await import('vitest');
  const runner = await import('./runner.js');
  const preview = await trial(
    ['13', 'codex', 'compaction-nohook', '0', '3', 'test-model', '--dry-run'],
    {},
  );
  roots.push(preview.root);
  const plans = preview.output.map((value) => planSchema.parse(JSON.parse(value)));
  expect(plans).toHaveLength(4);
  expect(plans[0]?.argv).not.toContain('--ephemeral');
  expect(plans[1]?.argv).toContain('resume');
  expect(plans[2]?.argv).toContain('model_auto_compact_token_limit=10000');
  expect(plans[2]?.stdin?.length).toBeGreaterThan(100000);
  expect(plans[3]?.argv.join(' ')).toContain('most recently');
  await expect(
    trial(['13', 'codex', 'compaction-nohook', '0', '4', 'test-model', '--dry-run'], {}),
  ).rejects.toThrow(/out of range/);
  const spy = vi.spyOn(runner, 'run').mockResolvedValue('session');
  try {
    const result = await trial(['13', 'codex', 'compaction-nohook', '0', '0', 'test'], {});
    roots.push(result.root);
    expect(spy.mock.calls.map(([options]) => options.codexCompactionPhase)).toEqual([
      'activation',
      'activation',
      'pressure',
      'question',
    ]);
    expect(spy.mock.calls.every(([options]) => options.persistent === true)).toBe(true);
  } finally {
    vi.restoreAllMocks();
  }
});
