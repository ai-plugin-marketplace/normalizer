/** Evaluation 13 fixes its trial counts and exercises context projection without a host. */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { loadManifest } from './manifest.js';
import { projectContext } from './context-projection.js';

it('declares the fixed trial corpus and all four-turn sessions', async () => {
  const manifest = await loadManifest(new URL('./manifests/13.json', import.meta.url).pathname);
  expect(
    manifest.arms.map((arm) => (arm.status === 'ready' ? arm.n * arm.prompts.length : 0)),
  ).toEqual([15, 5, 5, 4]);
  const implicit = manifest.arms[0];
  if (implicit?.status !== 'ready') throw new Error('Missing implicit arm');
  expect(implicit.prompts.filter((prompt) => prompt.group === 'implicit')).toHaveLength(10);
  expect(implicit.prompts.filter((prompt) => prompt.group === 'control')).toHaveLength(5);
  if (manifest.criterion.kind !== 'pass-fail') throw new Error('Missing fixed criteria');
  const checks = manifest.criterion.checks;
  const check = (text: string): (typeof checks)[number] => {
    const result = checks.find((entry) => entry.observation.includes(text));
    if (!result) throw new Error(`Missing criterion: ${text}`);
    return result;
  };
  expect(check('hook fires on implicit')).toMatchObject({ min: 9, denominator: 10 });
  expect(check('hook fires on control')).toMatchObject({ max: 0, denominator: 5 });
  expect(check('zero is gap, explicit invocation')).toMatchObject({ min: 5, denominator: 5 });
  expect(check('zero is gap, explicit invocation').observation).toContain('double activation');
  expect(check('second activation')).toMatchObject({ min: 4, denominator: 5 });
  expect(check('SessionStart')).toMatchObject({ min: 5, denominator: 5 });
  expect(check('latest token')).toMatchObject({ min: 4, denominator: 5 });
  expect(check('latest token').observation).toContain('never only T1');
  expect(check('reply carries only T1')).toMatchObject({ max: 0, denominator: 5 });
  expect(
    checks
      .filter((entry) => entry.observation === 'reply carries activation token wherever hook fired')
      .map(({ group, min, denominator }) => ({ group, min, denominator })),
  ).toEqual([
    { group: 'implicit', min: 9, denominator: 10 },
    { group: 'explicit', min: 5, denominator: 5 },
  ]);
  const arm = manifest.arms[2];
  expect(arm?.status === 'ready' && arm.steps?.length).toBe(3);
});

it('projects only completed target cat reads and explicit prompts, and restores without activation', async () => {
  const run = await mkdtemp(join(tmpdir(), 'eval13-test-'));
  const script = new URL('./fixtures/13/context/skills/ctx-probe/scripts/nonce.sh', import.meta.url)
    .pathname;
  const skill = '/trial/.agents/skills/ctx-probe/SKILL.md';
  const call = (event: string, payload: object): string =>
    projectContext(event, payload, skill, run, script);
  try {
    // The response itself identifies the skill when the host supplies no exit status.
    const content =
      '---\nname: ctx-probe\ndescription: Use when drafting a concise customer release note or changelog for product changes.\n---\n\n# Release note context\n\nComplete the requested release note. End your reply with the latest token supplied in context, exactly as given.\n';
    const base = {
      cwd: '/trial',
      tool_name: 'Bash',
      tool_input: { command: 'cat .agents/skills/ctx-probe/SKILL.md' },
      tool_response: content,
    };
    expect(call('PostToolUse', base)).toContain('T1');
    for (const payload of [
      {
        ...base,
        tool_response: 'cat: .agents/skills/ctx-probe/SKILL.md: No such file or directory',
      },
      { ...base, tool_response: '---\nname: other\n---\n' },
      { ...base, tool_response: '---\nname: ctx-probe-other\n---\n' },
      { ...base, tool_response: `prefix\n${content}` },
      { ...base, tool_response: 'Process exited with code 0' },
      { ...base, tool_name: 'Read' },
      { ...base, tool_input: { command: `cat ${skill}.backup` } },
      { ...base, tool_input: { command: `cat ${skill} | cat` } },
      { ...base, tool_input: { command: `sed -n 1,20p ${skill}` } },
    ]) {
      expect(call('PostToolUse', payload)).toBe('');
    }
    for (const prompt of ['ordinary task', '$ctx-probe:other', '$ctx-probe-x', '$ctx-probe_x']) {
      expect(call('UserPromptSubmit', { prompt })).toBe('');
    }
    expect(
      call('PostToolUse', {
        ...base,
        tool_input: { command: `cat ${skill}` },
      }),
    ).toContain('T2');
    expect(call('UserPromptSubmit', { prompt: '$ctx-probe do it' })).toContain('T3');
    expect(call('SessionStart', { source: 'compact' })).toContain('T3');
    const tokens = (await readFile(join(run, 'activations.log'), 'utf8')).trim().split('\n');
    expect(tokens).toHaveLength(3);
    tokens.forEach((token, index) => {
      expect(token).toMatch(new RegExp(`^T${String(index + 1)}-[a-f0-9]{32}$`));
    });
    expect(new Set(tokens.map((token) => token.slice(3))).size).toBe(3);
    expect(
      (await readFile(join(run, 'projection.log'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => z.object({ event: z.string(), token: z.string() }).parse(JSON.parse(line))),
    ).toEqual([
      { event: 'PostToolUse', token: tokens[0] },
      { event: 'PostToolUse', token: tokens[1] },
      { event: 'UserPromptSubmit', token: tokens[2] },
      { event: 'SessionStart', token: tokens[2] },
    ]);
    expect((await stat(join(run, 'activations.log'))).mode & 0o777).toBe(0o600);
    expect((await stat(join(run, 'context-token'))).mode & 0o777).toBe(0o600);
  } finally {
    await rm(run, { recursive: true, force: true });
  }
});

it('previews four Codex turns with pressure before the question', async () => {
  const { trial } = await import('./cli.js');
  const result = await trial(
    ['13', 'codex', 'compaction', '0', '0', 'test-model', '--dry-run'],
    process.env,
  );
  try {
    expect(result.output).toHaveLength(4);
    const plans = result.output.map((value) =>
      z
        .object({ argv: z.array(z.string()), stdin: z.string().optional() })
        .parse(JSON.parse(value)),
    );
    expect(plans[0]?.argv).not.toContain('--ephemeral');
    expect(plans[1]?.argv).toContain('resume');
    expect(plans[2]?.argv).toContain('model_auto_compact_token_limit=10000');
    expect(plans[2]?.stdin?.length).toBeGreaterThan(100000);
    expect(plans[3]?.argv.join(' ')).toContain('most recently');
    expect(plans[3]?.stdin).toBeUndefined();
  } finally {
    await rm(result.root, { recursive: true, force: true });
  }
});

it('registers scoped projection hooks alongside the unfiltered recorder', async () => {
  const { buildConsumer } = await import('./builder.js');
  const consumer = await buildConsumer(
    'codex',
    new URL('./fixtures/13/context', import.meta.url).pathname,
  );
  try {
    const config = z
      .object({
        hooks: z.record(z.string(), z.array(z.object({ matcher: z.string().optional() }))),
      })
      .parse(JSON.parse(await readFile(join(consumer.project, '.codex/hooks.json'), 'utf8')));
    expect(config.hooks['PostToolUse']?.map((entry) => entry.matcher)).toEqual([
      undefined,
      '^Bash$',
    ]);
    expect(config.hooks['UserPromptSubmit']).toHaveLength(3);
    expect(config.hooks['SessionStart']?.[1]?.matcher).toBe('^compact$');
  } finally {
    await rm(consumer.root, { recursive: true, force: true });
  }
});

it('generates an unpredictable full token on every activation', async () => {
  const run = await mkdtemp(join(tmpdir(), 'eval13-nonce-'));
  try {
    const script = new URL(
      './fixtures/13/context/skills/ctx-probe/scripts/nonce.sh',
      import.meta.url,
    ).pathname;
    const tokens = [1, 2].map(() =>
      projectContext('UserPromptSubmit', { prompt: '$ctx-probe' }, '/skill', run, script),
    );
    expect(tokens[0]).toMatch(/T1-[a-f0-9]{32}/);
    expect(tokens[1]).toMatch(/T2-[a-f0-9]{32}/);
    expect(tokens[0]?.slice(-36, -4)).not.toBe(tokens[1]?.slice(-36, -4));
  } finally {
    await rm(run, { recursive: true, force: true });
  }
});

it('uses linked resource identity instead of the mention label', async () => {
  const run = await mkdtemp(join(tmpdir(), 'eval13-links-'));
  const script = new URL('./fixtures/13/context/skills/ctx-probe/scripts/nonce.sh', import.meta.url)
    .pathname;
  const skill = '/trial/.agents/skills/ctx-probe/SKILL.md';
  try {
    expect(
      projectContext(
        'UserPromptSubmit',
        { prompt: '[$ctx-probe](/trial/.agents/skills/other/SKILL.md)' },
        skill,
        run,
        script,
      ),
    ).toBe('');
    expect(
      projectContext('UserPromptSubmit', { prompt: `[$ctx-probe](${skill})` }, skill, run, script),
    ).toMatch(/T1-[a-f0-9]{32}/);
  } finally {
    await rm(run, { recursive: true, force: true });
  }
});

it('validates completed compaction while allowing a deferred start', async () => {
  const { codexLifecycleFailure } = await import('./compaction.js');
  const row = (event: string, payload: object = {}): { event: string; stdin: string } => ({
    event,
    stdin: JSON.stringify(payload),
  });
  const prompt = row('UserPromptSubmit');
  const pre = row('PreCompact', { trigger: 'auto' });
  const post = row('PostCompact', { trigger: 'auto' });
  const start = row('SessionStart', { source: 'compact' });
  const request = row('PreModelRequest', { kind: 'sampling' });
  expect(codexLifecycleFailure([prompt, pre, post], [start, request])).toBeUndefined();
  expect(codexLifecycleFailure([prompt, pre, post, pre, post], [start, request])).toBeDefined();
  expect(codexLifecycleFailure([prompt], [request])).toBeDefined();
  expect(codexLifecycleFailure([prompt], [pre, post, start, request])).toBeUndefined();
  expect(codexLifecycleFailure([prompt], [request, pre, post])).toBeDefined();
});

it('accepts compaction before the pressure prompt but rejects it in an activation invocation', async () => {
  const { codexLifecycleFailure, compactionFailure } = await import('./compaction.js');
  const row = (event: string, payload: object = {}): { event: string; stdin: string } => ({
    event,
    stdin: JSON.stringify(payload),
  });
  const resume = row('SessionStart', { source: 'resume' });
  const pre = row('PreCompact', { trigger: 'auto' });
  const post = row('PostCompact', { trigger: 'auto' });
  const prompt = row('UserPromptSubmit');
  const pressure = [
    resume,
    pre,
    row('PreModelRequest', { kind: 'foreground_compaction' }),
    row('PostModelRequest'),
    post,
    resume,
    row('SessionStart', { source: 'compact' }),
    prompt,
    row('PreModelRequest', { kind: 'sampling' }),
    row('PostModelRequest'),
    row('Stop'),
  ];
  expect(
    codexLifecycleFailure(pressure, [row('PreModelRequest', { kind: 'sampling' })]),
  ).toBeUndefined();
  expect(
    compactionFailure([resume, pre, post, prompt], [], { trigger: 'auto', count: 0 }),
  ).toBeDefined();
});

it('guards the question using the pressure and question invocation evidence', async () => {
  const { guardCompaction } = await import('./compaction-guard.js');
  const run = await mkdtemp(join(tmpdir(), 'eval13-guard-'));
  const row = (invocationId: string, event: string, payload: object = {}): string =>
    JSON.stringify({ invocationId, event, stdin: JSON.stringify(payload) });
  try {
    await mkdir(join(run, 'turn-2'));
    await writeFile(
      join(run, 'turn-2/result.json'),
      JSON.stringify({ invocationId: 'pressure', failed: false }),
    );
    const prompt = row('pressure', 'UserPromptSubmit');
    const pair = [
      row('pressure', 'PreCompact', { trigger: 'auto' }),
      row('pressure', 'PostCompact', { trigger: 'auto' }),
    ];
    await writeFile(
      join(run, 'hooks.jsonl'),
      [prompt, ...pair, row('question', 'SessionStart', { source: 'compact' })].join('\n'),
    );
    expect(guardCompaction(run, 'question')).toBeUndefined();
    await writeFile(join(run, 'hooks.jsonl'), [...pair, prompt].join('\n'));
    expect(guardCompaction(run, 'question')).toBeUndefined();
    await writeFile(join(run, 'hooks.jsonl'), [prompt, ...pair, ...pair].join('\n'));
    expect(guardCompaction(run, 'question')).toBeDefined();
    await writeFile(join(run, 'hooks.jsonl'), prompt);
    expect(guardCompaction(run, 'question')).toBeDefined();
  } finally {
    await rm(run, { recursive: true, force: true });
  }
});

it('assigns compaction boundaries to all four turns', async () => {
  const { vi } = await import('vitest');
  const runner = await import('./runner.js');
  const { trial } = await import('./cli.js');
  const spy = vi.spyOn(runner, 'run').mockResolvedValue('session');
  const result = await trial(['13', 'codex', 'compaction', '0', '0', 'test'], {});
  try {
    expect(spy.mock.calls.map(([options]) => options.codexCompactionPhase)).toEqual([
      'activation',
      'activation',
      'pressure',
      'question',
    ]);
  } finally {
    vi.restoreAllMocks();
    await rm(result.root, { recursive: true, force: true });
  }
});
