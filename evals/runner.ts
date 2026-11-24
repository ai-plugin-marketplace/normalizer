/** Host launch contracts, credential refusals, reservations and per-invocation evidence. */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canaryPresent, isRow, parseJsonl, skillLoaded } from './assertions.js';
import type { Row } from './assertions.js';
import { codexLifecycleFailure, compactionFailure } from './compaction.js';
import type { ICompactionExpectation } from './compaction.js';
import { reserveRun } from './caps.js';
import { claudeTempPaths } from './claude-temp.js';
import { executeCodexApp } from './codex-app-transport.js';
import { packageFile } from './paths.js';
import { claudePolicy } from './permissions.js';
import { hookEvidence, mcpFailureReason } from './evidence.js';
import type { IInvocationIdentity } from './evidence.js';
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
  /** Compaction pressure is scoped to a single invocation, never inherited by resumed questions. */
  readonly autoCompactPercent?: number;
  readonly autoCompactWindow?: number;
  /** A context-only turn cannot refill its history by reading files or invoking skills. */
  readonly contextOnly?: boolean;
  /** Multi-turn Codex trials require a persisted session. */
  readonly persistent?: boolean;
  readonly modelAutoCompactTokenLimit?: number;
  readonly compaction?: ICompactionExpectation;
  /** Expected compact-source session starts for this Codex invocation. */
  readonly codexCompactionPhase?: 'activation' | 'pressure' | 'question';
  readonly requireDynamicActivation?: boolean;
  readonly mcpServer?: string;
  /** Only the MCP failure scenario requires proof that the fixture received a tool call. */
  readonly requireMcpFailure?: boolean;
  readonly turn?: number;
}
/** Secret values stay in memory; dry-run serialization exposes only environment names. @internal */
export interface ILaunchPlan {
  /** Fresh ownership marker shared by the host hooks and the fixture process. */
  readonly invocationId: string;
  readonly binary: Host;
  readonly argv: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly timeoutMs: number;
  /** Print-mode context travels as one input message instead of a platform-limited argument. */
  readonly stdin?: string;
  /** The app-server model is carried in the thread request, not argv. */
  readonly appModel?: string;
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
  const invocationId = randomUUID();
  const env: NodeJS.ProcessEnv = {
    PATH: source['PATH'] ?? '/usr/bin:/bin',
    HOME: consumer.home,
    USERPROFILE: consumer.home,
    XDG_CONFIG_HOME: join(consumer.home, '.config'),
    XDG_DATA_HOME: join(consumer.home, '.local/share'),
    TMPDIR: join(consumer.root, 'tmp'),
    RUN: consumer.runDir,
    ...(consumer.hookTrial ? { EFFECTS: join(consumer.root, 'effects') } : {}),
    EVAL_INVOCATION_ID: invocationId,
    ...(options.codexCompactionPhase === 'question' ? { EVAL_COMPACTION_GUARD: '1' } : {}),
    [host === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']: consumer.hostHome,
    ...(host === 'codex' && consumer.hookTrial
      ? {}
      : { [credentials[host]]: source[credentials[host]] }),
  };
  let argv: string[];
  if (host === 'claude') {
    // Validate before reservation: long paths would silently select a denied shared-session fallback.
    env['CLAUDE_CODE_TMPDIR'] = claudeTempPaths(consumer.claudeTemp).root;
    argv = [
      '-p',
      ...(options.contextOnly ? [] : [options.prompt]),
      '--plugin-dir',
      consumer.plugin,
      '--setting-sources',
      'project',
      '--strict-mcp-config',
      '--settings',
      join(consumer.root, 'claude-settings.json'),
      '--permission-mode',
      'dontAsk',
      '--allowedTools',
      claudePolicy(consumer).permissions.allow.join(','),
      '--model',
      options.model,
      '--max-budget-usd',
      String(options.limits.claude.budgetUsd),
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-hook-events',
    ];
    if (options.mcpServer) {
      argv.push(
        '--mcp-config',
        JSON.stringify({
          mcpServers: {
            failure: {
              command: process.execPath,
              args: [options.mcpServer, join(consumer.runDir, 'mcp-calls.jsonl'), invocationId],
            },
          },
        }),
      );
    }
    if (options.resume) {
      argv.push('--resume', options.resume);
    }
    if (options.contextOnly) {
      argv.push('--tools', '');
    }
    if (options.autoCompactWindow !== undefined) {
      env['CLAUDE_CODE_AUTO_COMPACT_WINDOW'] = String(options.autoCompactWindow);
    }
    if (options.autoCompactPercent !== undefined) {
      env['CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'] = String(options.autoCompactPercent);
    }
  } else if (consumer.hookTrial) {
    argv = ['app-server', '-c', 'cli_auth_credentials_store="ephemeral"'];
    if (options.mcpServer) {
      argv.push(
        '-c',
        `mcp_servers.failure.command=${JSON.stringify(process.execPath)}`,
        '-c',
        `mcp_servers.failure.args=${JSON.stringify([options.mcpServer, join(consumer.runDir, 'mcp-calls.jsonl'), invocationId])}`,
        '-c',
        'mcp_servers.failure.enabled_tools=["always_error"]',
        '-c',
        'mcp_servers.failure.tools.always_error.approval_mode="approve"',
      );
    }
  } else {
    argv = [
      'exec',
      '--json',
      ...(options.persistent ? [] : ['--ephemeral']),
      '-c',
      'default_permissions="eval-trial"',
      '--skip-git-repo-check',
      '--dangerously-bypass-hook-trust',
      '-C',
      consumer.project,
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
        `mcp_servers.failure.args=${JSON.stringify([options.mcpServer, join(consumer.runDir, 'mcp-calls.jsonl'), invocationId])}`,
        '-c',
        'mcp_servers.failure.enabled_tools=["always_error"]',
        '-c',
        'mcp_servers.failure.tools.always_error.approval_mode="approve"',
      );
    }
    if (options.modelAutoCompactTokenLimit !== undefined) {
      argv.push(
        '-c',
        `model_auto_compact_token_limit=${String(options.modelAutoCompactTokenLimit)}`,
      );
    }
    if (options.resume) {
      argv.push('resume', options.resume);
    }
    argv.push(options.contextOnly ? '-' : options.prompt);
  }
  return {
    invocationId,
    binary: host,
    argv,
    env,
    cwd: consumer.project,
    timeoutMs: options.limits[host].timeoutMs,
    ...(host === 'codex' && consumer.hookTrial ? { appModel: options.model } : {}),
    ...(options.contextOnly || (host === 'codex' && consumer.hookTrial)
      ? { stdin: options.prompt }
      : {}),
  };
}

/** An absent observer file carries no evidence; other filesystem failures remain errors. */
async function observerText(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return '';
    }
    throw error;
  }
}

/** Serialize redacted launch input and environment names; never serialize a launch plan directly. @internal */
export function dryRun(plan: ILaunchPlan, additionalSecrets: readonly string[] = []): string {
  const secrets = [
    ...additionalSecrets,
    ...Object.values(plan.env).filter(
      (value): value is string =>
        typeof value === 'string' &&
        (value === plan.env['CODEX_API_KEY'] || value === plan.env['CLAUDE_CODE_OAUTH_TOKEN']),
    ),
  ];
  return JSON.stringify(
    {
      binary: plan.binary,
      argv: plan.argv.map((arg) => redact(arg, secrets)),
      ...(plan.stdin !== undefined ? { stdin: redact(plan.stdin, secrets) } : {}),
      ...(plan.appModel !== undefined ? { appModel: redact(plan.appModel, secrets) } : {}),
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
    return dryRun(plan, [source[credentials[options.host]] ?? '']);
  }
  const credential = source[credentials[options.host]];
  if (!credential?.trim()) {
    throw new Error(`${options.host} credential ${credentials[options.host]} is required`);
  }
  if (source['EVALS_LIVE'] !== '1') {
    throw new Error('Executable runs require EVALS_LIVE=1');
  }
  const secrets = [credential];
  // JSONL may encode a credential's control characters rather than its literal bytes.
  const appSecrets = [credential, JSON.stringify(credential).slice(1, -1)];
  // Redact values before JSON encoding, preserving valid evidence even for punctuation in credentials.
  const serializeEvidence = (value: unknown): string =>
    JSON.stringify(value, (_key: string, item: unknown) =>
      typeof item === 'string' ? redact(item, appSecrets) : item,
    );
  // Prompts, paths and model selectors must not smuggle credentials into persisted launch metadata.
  if (
    plan.argv.some((arg) => arg.includes(credential)) ||
    plan.stdin?.includes(credential) ||
    plan.appModel?.includes(credential)
  ) {
    throw new Error('Credential found in launch input');
  }
  await reserveRun(options.state, options.host, options.limits[options.host].cap);
  const dir = join(options.consumer.runDir, `turn-${String(options.turn ?? 0)}`);
  await mkdir(dir, { mode: 0o700 });
  await writeFile(join(dir, 'launch.json'), dryRun(plan, [credential]), { mode: 0o600 });
  let hostVersion = 'unavailable';
  let resultWritten = false;
  try {
    // A version probe never consumes the conversation's stdin message or reserves another slot.
    const version = await executeProcess(plan.binary, ['--version'], {
      cwd: plan.cwd,
      env: plan.env,
      timeoutMs: 10000,
    });
    if (version.exitCode !== 0 || version.timedOut) {
      throw new Error('Host version probe failed');
    }
    hostVersion = redact(version.stdout.trim(), secrets);
    const hookFile = join(options.consumer.runDir, 'hooks.jsonl');
    const mcpFile = join(options.consumer.runDir, 'mcp-calls.jsonl');
    // A resumed turn must produce its own evidence rather than inheriting an earlier observation.
    const priorHooks = await observerText(hookFile);
    const priorMcp = options.requireMcpFailure ? await observerText(mcpFile) : '';
    const startedAt = Date.now();
    let appOutcome: Awaited<ReturnType<typeof executeCodexApp>> | undefined;
    if (options.host === 'codex' && options.consumer.hookTrial) {
      const pkg: unknown = JSON.parse(await readFile(packageFile, 'utf8'));
      if (!isRow(pkg) || typeof pkg['version'] !== 'string')
        throw new Error('Missing package version');
      appOutcome = await executeCodexApp(plan.binary, plan.argv, plan, {
        cwd: plan.cwd,
        home: options.consumer.hostHome,
        model: options.model,
        prompt: options.prompt,
        version: pkg['version'],
        apiKey: credential,
      });
      await writeFile(
        join(dir, 'notifications.jsonl'),
        redact(
          appOutcome.session.notifications.map((row) => JSON.stringify(row)).join('\n') + '\n',
          appSecrets,
        ),
        { mode: 0o600 },
      );
    }
    const outcome = appOutcome ?? (await executeProcess(plan.binary, plan.argv, plan));
    const endedAt = Date.now();
    const transcript = redact(outcome.stdout, appOutcome ? appSecrets : secrets);
    await writeFile(join(dir, 'transcript.jsonl'), transcript, { mode: 0o600 });
    await writeFile(
      join(dir, 'stderr.txt'),
      redact(outcome.stderr, appOutcome ? appSecrets : secrets),
      { mode: 0o600 },
    );
    let metadata = transcriptMetadata(options.host, options.model, [], []);
    let parseError = false;
    let rows: Row[] = [];
    // Preserve host failure details independently of corrupt observer evidence.
    try {
      rows = parseJsonl(transcript);
      metadata = appOutcome
        ? {
            modelId: appOutcome.session.identity.modelId || options.model,
            modelIdSource: appOutcome.session.identity.modelId ? 'host' : 'requested',
            ...(appOutcome.session.identity.threadId
              ? { sessionId: appOutcome.session.identity.threadId }
              : {}),
            completed: appOutcome.session.done,
            failed: Boolean(appOutcome.protocolError),
          }
        : transcriptMetadata(options.host, options.model, rows, []);
    } catch {
      parseError = true;
    }
    const identity: IInvocationIdentity = {
      invocationId: plan.invocationId,
      startedAt,
      endedAt,
      project: options.consumer.project,
      ...(metadata.sessionId ? { sessionId: metadata.sessionId } : {}),
    };
    let recorderFailure: string | undefined = 'Recorder log missing or empty for this invocation';
    let mcpFailure: string | undefined;
    let compactionReason: string | undefined;
    try {
      const hookText = await observerText(hookFile);
      const evidence = await hookEvidence(
        parseJsonl(hookText.startsWith(priorHooks) ? hookText.slice(priorHooks.length) : ''),
        options.host,
        identity,
        rows,
      );
      recorderFailure = evidence.failureReason;
      if (options.compaction) {
        compactionReason = compactionFailure(evidence.hooks, rows, options.compaction);
      }
      if (options.codexCompactionPhase === 'activation') {
        compactionReason = compactionFailure(evidence.hooks, rows, { trigger: 'auto', count: 0 });
      } else if (options.codexCompactionPhase === 'question') {
        const pressureResult: unknown = JSON.parse(
          await readFile(join(options.consumer.runDir, 'turn-2/result.json'), 'utf8'),
        );
        const receipt: unknown = JSON.parse(
          await readFile(join(options.consumer.runDir, 'compaction-guard.json'), 'utf8'),
        );
        if (
          !isRow(pressureResult) ||
          typeof pressureResult['invocationId'] !== 'string' ||
          !isRow(receipt) ||
          receipt['invocationId'] !== plan.invocationId ||
          receipt['reason'] !== null
        ) {
          compactionReason = 'Compaction guard did not accept this question';
        } else {
          const pressure = parseJsonl(priorHooks).filter(
            (row) => row['invocationId'] === pressureResult['invocationId'],
          );
          compactionReason = codexLifecycleFailure(pressure, evidence.hooks);
        }
      }
      if (!appOutcome)
        metadata = transcriptMetadata(options.host, options.model, rows, evidence.hooks);
    } catch {
      parseError = true;
    }
    if (options.requireMcpFailure) {
      mcpFailure = 'MCP failure tool was never executed; no fixture execution receipt';
      try {
        const mcpText = await observerText(mcpFile);
        mcpFailure = mcpFailureReason(
          parseJsonl(mcpText.startsWith(priorMcp) ? mcpText.slice(priorMcp.length) : ''),
          identity,
          rows,
        );
      } catch {
        parseError = true;
      }
    }
    const reasons: string[] = [];
    if (options.requireDynamicActivation) {
      const tokens = (await observerText(join(options.consumer.runDir, 'nonce.log')))
        .trim()
        .split('\n');
      const token = tokens[0];
      if (
        !skillLoaded(rows, 'claude', 'dynamic-token') ||
        tokens.length !== 1 ||
        !token ||
        !/^CANARY_DYNAMIC_[a-f0-9]{32}$/.test(token) ||
        !canaryPresent(rows, token)
      ) {
        reasons.push(
          'Dynamic-context activation requires a successful skill load, one nonce receipt and its initial answer',
        );
      }
    }
    if (compactionReason) {
      reasons.push(compactionReason);
    }
    if (metadata.failureReason) {
      reasons.push(metadata.failureReason);
    } else if (metadata.failed) {
      reasons.push('Host reported an unsuccessful invocation');
    }
    if (
      options.host === 'claude' &&
      /Ignoring\s+\d+\s+permissions\.[^\r\n]+entr(?:y|ies)/i.test(outcome.stderr)
    ) {
      reasons.push(
        'Claude ignored project permission entries; workspace trust or permission policy was not applied',
      );
    }
    if (appOutcome?.protocolError) reasons.push(appOutcome.protocolError);
    if (recorderFailure) {
      reasons.push(recorderFailure);
    }
    if (mcpFailure) {
      reasons.push(mcpFailure);
    }
    if (outcome.timedOut) {
      reasons.push('Host invocation timed out');
    }
    if (outcome.outputLimit) {
      reasons.push('Host invocation exceeded the output limit');
    }
    if (outcome.exitCode !== 0) {
      reasons.push(`Host exited with status ${String(outcome.exitCode)}`);
    }
    if (parseError) {
      reasons.push('Invalid transcript or observer evidence');
    }
    if (!metadata.completed) {
      reasons.push('Host stream ended without a completion event');
    }
    const failureReason = redact(reasons.join('; '), secrets);
    await writeFile(
      join(dir, 'result.json'),
      serializeEvidence({
        host: options.host,
        hostVersion,
        invocationId: plan.invocationId,
        ...(appOutcome ? { turnId: appOutcome.session.identity.turnId } : {}),
        ...metadata,
        failed: reasons.length > 0,
        ...(failureReason ? { failureReason } : {}),
        requestedModel: options.model,
        exitCode: outcome.exitCode,
        timedOut: outcome.timedOut,
        outputLimit: outcome.outputLimit,
        parseError,
      }),
      { mode: 0o600 },
    );
    resultWritten = true;
    if (failureReason) {
      throw new Error(failureReason);
    }
    return redact(metadata.sessionId ?? '', appSecrets);
  } catch (error) {
    if (!resultWritten) {
      await writeFile(
        join(dir, 'result.json'),
        serializeEvidence({
          host: options.host,
          hostVersion,
          invocationId: plan.invocationId,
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
      serializeEvidence({
        host: options.host,
        hostVersion,
        invocationId: plan.invocationId,
        modelId: options.model,
        modelIdSource: 'requested',
        error: error instanceof Error ? error.message : 'Unknown launch failure',
      }),
      { mode: 0o600 },
    );
    throw new Error(
      redact(
        `Invocation failed: ${error instanceof Error ? error.message : 'Unknown launch failure'}; retained evidence in ${dir}`,
        appSecrets,
      ),
    );
  }
}
