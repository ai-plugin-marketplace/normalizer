/** Launch boundaries must keep unrelated files outside every turn's readable scope.
 * These tests inspect generated policy; they do not claim live host enforcement.
 * @see https://code.claude.com/docs/en/permissions.md
 * @see https://code.claude.com/docs/en/sandboxing.md
 * @see https://learn.chatgpt.com/docs/permissions.md
 * @see https://code.claude.com/docs/en/skills.md#permission-checks-on-injected-commands */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { isRow } from './assertions.js';
import { buildConsumer } from './builder.js';
import { readLimits } from './caps.js';
import { launchPlan } from './runner.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});
async function setup(host: 'claude' | 'codex', fixture = '1/control') {
  const consumer = await buildConsumer(
    host,
    new URL(`./fixtures/${fixture}`, import.meta.url).pathname,
  );
  roots.push(consumer.root, ...(consumer.claudeTemp ? [consumer.claudeTemp] : []));
  return {
    host,
    consumer,
    state: join(consumer.root, 'state'),
    model: 'test-choice',
    prompt: 'unused',
    limits: await readLimits(),
    dry: true,
  };
}
it('scopes Claude reads to the trial, with strict shell confinement and no blanket file-tool grants', async () => {
  const options = await setup('claude');
  const { consumer } = options;
  const settings: unknown = JSON.parse(
    await readFile(join(consumer.project, '.claude/settings.json'), 'utf8'),
  );
  expect(settings).toMatchObject({
    permissions: {
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
      additionalDirectories: [consumer.plugin, consumer.runDir],
      allow: [`Read(/${consumer.root}/**)`, 'Skill'],
    },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: false,
      allowUnsandboxedCommands: false,
      excludedCommands: [],
      filesystem: { denyRead: ['/'], allowWrite: [consumer.runDir, consumer.claudeTemp] },
    },
  });
  const plan = launchPlan(options, {});
  const tools = plan.argv[plan.argv.indexOf('--allowedTools') + 1];
  expect(tools).toBe(`Read(/${consumer.root}/**),Skill`);
  expect(plan.argv).toContain('--settings');
  if (
    !isRow(settings) ||
    !isRow(settings['sandbox']) ||
    !isRow(settings['sandbox']['filesystem'])
  ) {
    throw new Error('Missing sandbox filesystem policy');
  }
  expect(settings['sandbox']['filesystem']['allowRead']).toEqual([
    consumer.root,
    '/bin',
    '/usr/bin',
    '/usr/lib',
    '/lib',
    '/lib64',
    '/System/Library',
    ...(process.platform === 'darwin' ? ['/private/var/select/sh'] : []),
    process.execPath,
  ]);
});
it.each(['claude', 'codex'] as const)(
  'does not grant the external sentinel or its configuration-like files to %s',
  async (host) => {
    const outside = await mkdtemp(join(tmpdir(), 'eval-external-sentinel-'));
    roots.push(outside);
    const sentinel = join(outside, 'private-config.json');
    await writeFile(sentinel, 'UNREADABLE_SENTINEL');
    const options = await setup(host);
    const plan = launchPlan(options, {});
    expect(relative(options.consumer.root, sentinel).startsWith('..')).toBe(true);
    if (host === 'claude') {
      const settings: unknown = JSON.parse(
        await readFile(join(options.consumer.project, '.claude/settings.json'), 'utf8'),
      );
      expect(settings).toMatchObject({
        permissions: {
          blockReadsOutsideWorkingDirectories: true,
          additionalDirectories: [options.consumer.plugin, options.consumer.runDir],
          allow: [`Read(/${options.consumer.root}/**)`, 'Skill'],
        },
      });
      expect(JSON.stringify(settings)).not.toContain(outside);
    } else {
      const profile = await readFile(join(options.consumer.hostHome, 'config.toml'), 'utf8');
      expect(profile).toContain('\n":root" = "deny"\n');
      expect(profile).toContain('\n":minimal" = "read"\n');
      expect(profile).toContain(
        '[permissions.eval-trial.filesystem.":workspace_roots"]\n"." = "read"',
      );
      expect(profile).toContain('\n":tmpdir" = "deny"\n');
      expect(profile).toContain('\n":slash_tmp" = "deny"\n');
      expect(profile).not.toContain(outside);
      expect(profile).not.toContain('sandbox_mode');
      expect(plan.argv).not.toContain('--sandbox');
      expect(plan.argv).toContain('default_permissions="eval-trial"');
    }
  },
);
it('uses only the workspace profile for Codex and keeps API-only authentication', async () => {
  const options = await setup('codex');
  const profile = await readFile(join(options.consumer.hostHome, 'config.toml'), 'utf8');
  expect(profile).toContain('[permissions.eval-trial]\nextends = ":read-only"');
  expect(profile).toContain('[permissions.eval-trial.network]\nenabled = false');
  const plan = launchPlan(options, {
    CODEX_API_KEY: 'synthetic-test-credential',
    OPENAI_API_KEY: 'unwanted',
  });
  expect(plan.env['CODEX_HOME']).toBe(options.consumer.hostHome);
  expect(plan.env['OPENAI_API_KEY']).toBeUndefined();
  expect(plan.argv).toContain('cli_auth_credentials_store="file"');
});
it.each(['manual', 'auto'])(
  'preapproves exactly the evaluation 2 nonce command in the %s arm on every turn',
  async (arm) => {
    const options = await setup('claude', '2/dynamic');
    const script = join(options.consumer.plugin, 'skills/dynamic-token/scripts/nonce.sh');
    const command = `sh ${JSON.stringify(script)}`;
    const rule = `Bash(${command})`;
    const settings: unknown = JSON.parse(
      await readFile(join(options.consumer.project, '.claude/settings.json'), 'utf8'),
    );
    expect(settings).toMatchObject({
      permissions: { allow: [`Read(/${options.consumer.root}/**)`, 'Skill', rule] },
    });
    const body = await readFile(
      join(options.consumer.plugin, 'skills/dynamic-token/SKILL.md'),
      'utf8',
    );
    expect(body).toContain('!`sh "${CLAUDE_SKILL_DIR}/scripts/nonce.sh"`');
    for (const resume of [undefined, 'same-session']) {
      const plan = launchPlan(
        {
          ...options,
          ...(resume ? { resume } : {}),
          ...(arm === 'auto' ? { autoCompactPercent: 1 } : {}),
        },
        {},
      );
      const allowed = plan.argv[plan.argv.indexOf('--allowedTools') + 1];
      expect(allowed).toBe(`Read(/${options.consumer.root}/**),Skill,${rule}`);
      expect(allowed).not.toContain('Bash(*)');
      expect(allowed).not.toContain('Bash(sh *)');
      expect(allowed).not.toContain('Bash(sh "/outside/nonce.sh")');
    }
  },
);
it('keeps recorder and MCP runtime code inside the generated project', async () => {
  const options = await setup('codex', '11/failures');
  const runtime = join(options.consumer.project, '.eval-runtime');
  for (const file of [
    'recorder.js',
    'entrypoint.js',
    'mcp-error.js',
    'assertions.js',
    'paths.js',
  ]) {
    expect(await readFile(join(runtime, file), 'utf8')).not.toBe('');
  }
  const hooks = await readFile(join(options.consumer.project, '.codex/hooks.json'), 'utf8');
  expect(hooks).toContain(runtime);
  expect(hooks).not.toContain('/evals/dist/');
});

it('seeds Claude project trust in the isolated configuration directory', async () => {
  const { consumer } = await setup('claude');
  const trust: unknown = JSON.parse(
    await readFile(join(consumer.hostHome, '.claude.json'), 'utf8'),
  );
  expect(trust).toEqual({ projects: { [consumer.project]: { hasTrustDialogAccepted: true } } });
});
it('persists Codex project trust before hook discovery and explicitly enables hooks', async () => {
  const { consumer } = await setup('codex');
  const profile = await readFile(join(consumer.hostHome, 'config.toml'), 'utf8');
  expect(profile).toContain(
    `[projects.${JSON.stringify(consumer.project)}]\ntrust_level = "trusted"`,
  );
  expect(profile).toContain('[features]\nhooks = true');
});
it('preapproves only the deterministic MCP tool without changing file or network policy', async () => {
  const options = await setup('codex', '11/failures');
  const plan = launchPlan(
    { ...options, mcpServer: join(options.consumer.runtime, 'mcp-error.js') },
    {},
  );
  expect(plan.argv).toContain('mcp_servers.failure.tools.always_error.approval_mode="approve"');
  expect(plan.argv).toContain('mcp_servers.failure.enabled_tools=["always_error"]');
  expect(plan.argv).not.toContain('--dangerously-bypass-approvals-and-sandbox');
  const profile = await readFile(join(options.consumer.hostHome, 'config.toml'), 'utf8');
  expect(profile).toContain('[permissions.eval-trial.network]\nenabled = false');
  expect(profile).toContain('\n":tmpdir" = "deny"\n');
});

it('subtracts every non-evidence trial tree from implicit shell write grants on every turn', async () => {
  const { consumer } = await setup('claude', '2/dynamic');
  const requiredDenials: unknown = expect.arrayContaining([
    consumer.project,
    consumer.plugin,
    consumer.home,
    consumer.hostHome,
    join(consumer.root, 'tmp'),
    '/tmp/claude',
    '/private/tmp/claude',
    ...(process.getuid
      ? [
          `/tmp/claude-${String(process.getuid())}`,
          `/private/tmp/claude-${String(process.getuid())}`,
        ]
      : []),
  ]);
  for (const file of [
    join(consumer.root, 'claude-settings.json'),
    join(consumer.project, '.claude/settings.json'),
  ]) {
    const settings: unknown = JSON.parse(await readFile(file, 'utf8'));
    expect(settings).toMatchObject({
      permissions: { additionalDirectories: [consumer.plugin, consumer.runDir] },
      sandbox: {
        filesystem: {
          denyWrite: requiredDenials,
          allowWrite: [consumer.runDir, consumer.claudeTemp],
        },
      },
    });
  }
});

it.each(['exec', 'app-server'] as const)(
  'isolates credentials from Codex %s tool environments and snapshots',
  async (transport) => {
    const options = await setup('codex');
    const consumer =
      transport === 'app-server'
        ? await buildConsumer('codex', new URL('./fixtures/hooks', import.meta.url).pathname, {
            hookTrial: { mode: 'allow', blockOnFailure: false },
          })
        : options.consumer;
    if (transport === 'app-server') roots.push(consumer.root);
    const profile = await readFile(join(consumer.hostHome, 'config.toml'), 'utf8');
    expect(profile).toContain('[shell_environment_policy]');
    expect(profile).toContain('ignore_default_excludes = false');
    expect(profile).toContain('exclude = ["*KEY*", "*TOKEN*", "*SECRET*"]');
    expect(profile).toContain('shell_snapshot = false');
    expect(profile).toContain('shell_snapshot_v2 = false');
    const plan = launchPlan(
      { ...options, consumer },
      {
        CODEX_API_KEY: 'synthetic-key',
        OPENAI_API_KEY: 'other-key',
        CLAUDE_CODE_OAUTH_TOKEN: 'other-token',
      },
    );
    expect(plan.env['CODEX_API_KEY']).toBe(transport === 'exec' ? 'synthetic-key' : undefined);
    expect(plan.env['OPENAI_API_KEY']).toBeUndefined();
    expect(plan.env['CLAUDE_CODE_OAUTH_TOKEN']).toBeUndefined();
  },
);
