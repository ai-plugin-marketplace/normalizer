/** Host launch contracts, credential refusals, reservations and per-invocation evidence. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJsonl } from './assertions.js';
import { reserveRun } from './caps.js';
import { transcriptMetadata } from './results.js';
import { executeProcess, redact } from './transport.js';
import type { Host, IConsumer, ILimits } from './types.js';

/** A launch is one host invocation; resumed turns each consume a reservation. @internal */
export interface IRunOptions {
  readonly host: Host;
  readonly consumer: IConsumer;
  readonly state: string;
  readonly model: string;
  readonly prompt: string;
  readonly limits: ILimits;
  readonly dry: boolean;
  readonly resume?: string;
  readonly autoCompactPercent?: number;
  readonly sandbox?: 'read-only' | 'workspace-write';
  readonly allowedTools?: readonly string[];
  readonly mcpServer?: string;
  readonly turn?: number;
}
/** Secret values stay in memory; dry-run serialization exposes only environment names. @internal */
export interface ILaunchPlan {
  readonly binary: Host;
  readonly argv: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly timeoutMs: number;
}
/** Each host receives exactly one supported credential source. */
const credentials: Readonly<Record<Host, string>> = {
  claude: 'CLAUDE_CODE_OAUTH_TOKEN',
  codex: 'CODEX_API_KEY',
};

/** Build flags from explicit inputs, never a shell command or inherited host configuration. @internal */
export function launchPlan(options: IRunOptions, source: NodeJS.ProcessEnv): ILaunchPlan {
  if (!options.model.trim() || !options.prompt.trim()) {
    throw new Error('Model and prompt are required');
  }
  const { consumer, host } = options;
  const env: NodeJS.ProcessEnv = {
    PATH: source['PATH'] ?? '/usr/bin:/bin',
    HOME: consumer.home,
    USERPROFILE: consumer.home,
    XDG_CONFIG_HOME: join(consumer.home, '.config'),
    XDG_DATA_HOME: join(consumer.home, '.local/share'),
    TMPDIR: join(consumer.root, 'tmp'),
    RUN: consumer.runDir,
    EVAL_NONCE_SCRIPT: fileURLToPath(new URL('./nonce.js', import.meta.url)),
    [host === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']: consumer.hostHome,
    [credentials[host]]: source[credentials[host]],
  };
  let argv: string[];
  if (host === 'claude') {
    argv = [
      '-p',
      options.prompt,
      '--plugin-dir',
      consumer.plugin,
      '--setting-sources',
      'project',
      '--strict-mcp-config',
      '--permission-mode',
      'dontAsk',
      '--allowedTools',
      (options.allowedTools ?? ['Read', 'Glob', 'Grep', 'Skill']).join(','),
      '--model',
      options.model,
      '--max-budget-usd',
      String(options.limits.claude.budgetUsd),
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-hook-events',
    ];
    if (options.resume) {
      argv.push('--resume', options.resume);
    }
    if (options.autoCompactPercent !== undefined) {
      env['CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'] = String(options.autoCompactPercent);
    }
  } else {
    argv = [
      'exec',
      '--json',
      '--ephemeral',
      '--sandbox',
      options.sandbox ?? 'read-only',
      '--skip-git-repo-check',
      '--dangerously-bypass-hook-trust',
      '-C',
      consumer.project,
      '-c',
      `projects.${JSON.stringify(consumer.project)}.trust_level="trusted"`,
      '-c',
      'cli_auth_credentials_store="file"',
      '-m',
      options.model,
    ];
    if (options.mcpServer) {
      argv.push(
        '-c',
        `mcp_servers.failure.command=${JSON.stringify(process.execPath)}`,
        '-c',
        `mcp_servers.failure.args=${JSON.stringify([options.mcpServer])}`,
      );
    }
    argv.push(options.prompt);
  }
  return {
    binary: host,
    argv,
    env,
    cwd: consumer.project,
    timeoutMs: options.limits[host].timeoutMs,
  };
}
/** Serialize argv and environment names only; never serialize a launch plan directly. @internal */
export function dryRun(plan: ILaunchPlan): string {
  return JSON.stringify(
    {
      binary: plan.binary,
      argv: plan.argv.map((arg) =>
        redact(
          arg,
          Object.values(plan.env).filter(
            (value): value is string =>
              typeof value === 'string' &&
              (value === plan.env['CODEX_API_KEY'] ||
                value === plan.env['CLAUDE_CODE_OAUTH_TOKEN']),
          ),
        ),
      ),
      envNames: Object.keys(plan.env).sort(),
      timeoutMs: plan.timeoutMs,
    },
    null,
    2,
  );
}

/**
 * Execute only after an explicit live opt-in. This module never obtains credentials from disk.
 * Results record both the requested model and a resolved identifier when the host exposes one.
 * @internal
 */
export async function run(options: IRunOptions, source: NodeJS.ProcessEnv): Promise<string> {
  const plan = launchPlan(options, source);
  if (options.dry) {
    return dryRun(plan);
  }
  const credential = source[credentials[options.host]];
  if (!credential?.trim()) {
    throw new Error(`${options.host} credential ${credentials[options.host]} is required`);
  }
  if (source['EVALS_LIVE'] !== '1') {
    throw new Error('Executable runs require EVALS_LIVE=1');
  }
  const secrets = [credential];
  // Prompts, paths and model selectors must not smuggle credentials into persisted launch metadata.
  if (plan.argv.some((arg) => arg.includes(credential))) {
    throw new Error('Credential found in argv');
  }
  await reserveRun(options.state, options.host, options.limits[options.host].cap);
  const dir = join(options.consumer.runDir, `turn-${String(options.turn ?? 0)}`);
  await mkdir(dir, { mode: 0o700 });
  await writeFile(join(dir, 'launch.json'), dryRun(plan), { mode: 0o600 });
  let hostVersion = 'unavailable';
  let resultWritten = false;
  try {
    const version = await executeProcess(plan.binary, ['--version'], { ...plan, timeoutMs: 10000 });
    if (version.exitCode !== 0 || version.timedOut) {
      throw new Error('Host version probe failed');
    }
    hostVersion = redact(version.stdout.trim(), secrets);
    const outcome = await executeProcess(plan.binary, plan.argv, plan);
    const transcript = redact(outcome.stdout, secrets);
    await writeFile(join(dir, 'transcript.jsonl'), transcript, { mode: 0o600 });
    await writeFile(join(dir, 'stderr.txt'), redact(outcome.stderr, secrets), { mode: 0o600 });
    let metadata = transcriptMetadata(options.host, options.model, [], []);
    let parseError = false;
    try {
      let hookText = '';
      try {
        hookText = await readFile(join(options.consumer.runDir, 'hooks.jsonl'), 'utf8');
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          throw error;
        }
      }
      metadata = transcriptMetadata(
        options.host,
        options.model,
        parseJsonl(transcript),
        parseJsonl(hookText),
      );
    } catch {
      parseError = true;
    }
    await writeFile(
      join(dir, 'result.json'),
      JSON.stringify({
        host: options.host,
        hostVersion,
        ...metadata,
        requestedModel: options.model,
        exitCode: outcome.exitCode,
        timedOut: outcome.timedOut,
        outputLimit: outcome.outputLimit,
        parseError,
      }),
      { mode: 0o600 },
    );
    resultWritten = true;
    if (
      outcome.exitCode !== 0 ||
      outcome.timedOut ||
      outcome.outputLimit ||
      parseError ||
      !metadata.completed ||
      metadata.failed
    ) {
      throw new Error('Host invocation failed; inspect run evidence');
    }
    return metadata.sessionId ?? '';
  } catch (error) {
    if (!resultWritten) {
      await writeFile(
        join(dir, 'result.json'),
        JSON.stringify({
          host: options.host,
          hostVersion,
          modelId: options.model,
          modelIdSource: 'requested',
          requestedModel: options.model,
          completed: false,
          failed: true,
        }),
        { mode: 0o600 },
      );
    }
    await writeFile(
      join(dir, 'failure.json'),
      JSON.stringify({
        host: options.host,
        hostVersion,
        modelId: options.model,
        modelIdSource: 'requested',
        error: redact(error instanceof Error ? error.message : 'Unknown launch failure', secrets),
      }),
      { mode: 0o600 },
    );
    throw new Error('Invocation failed; retained evidence in run directory');
  }
}
