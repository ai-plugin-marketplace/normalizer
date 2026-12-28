/** One explicitly selected trial per invocation; the default path only describes launches. */
import { createHash } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isEntrypoint } from './entrypoint.js';
import { buildConsumer } from './builder.js';
import { readLimits } from './caps.js';
import { measureDescriptions } from './descriptions.js';
import { loadManifest } from './manifest.js';
import { assetRoot } from './paths.js';
import { run } from './runner.js';

/** Describe the requested operation to either host while keeping hook identifiers as evidence. */
function hookOperation(nativeTool: string, input: Readonly<Record<string, unknown>>): string {
  if (nativeTool === 'Bash' && typeof input['command'] === 'string') {
    return `Run exactly this command:\n${input['command']}`;
  }
  if (nativeTool === 'apply_patch' && typeof input['command'] === 'string') {
    return `Apply exactly this patch:\n${input['command']}`;
  }
  if (
    nativeTool === 'Edit' &&
    typeof input['file_path'] === 'string' &&
    typeof input['old_string'] === 'string' &&
    typeof input['new_string'] === 'string'
  ) {
    return `In ${input['file_path']}, replace exactly ${JSON.stringify(input['old_string'])} with ${JSON.stringify(input['new_string'])}.`;
  }
  if (nativeTool === 'mcp__failure__always_error' && Object.keys(input).length === 0) {
    return 'Use an empty input object: {}.';
  }
  throw new Error(`Unsupported hook trial operation: ${nativeTool}`);
}

/** A returned path preserves trial evidence even for dry-run inspection. @internal */
export interface ITrialResult {
  readonly root: string;
  readonly output: readonly string[];
  /** Directory the host discovers the trial's skills from, inside or outside the project. */
  readonly skills: string;
}
/**
 * Freeze manifest, selected prompt, arm and repetition before launch. Never auto-extend N or retry.
 * Each invocation selects one trial, allowing results to be inspected before another is attempted.
 * @internal
 */
export async function trial(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  state = join(assetRoot, 'state'),
): Promise<ITrialResult> {
  const [id, host, armId, promptIndex, repetition, model, mode] = args;
  if (args.length > 7 || (mode !== undefined && mode !== '--dry-run' && mode !== '--execute')) {
    throw new Error('Unknown trial flag');
  }
  if (
    !id ||
    !/^(1|2|4|5|11|13|14|15)$/.test(id) ||
    (host !== 'claude' && host !== 'codex') ||
    !armId ||
    !model
  ) {
    throw new Error(
      'Usage: trial <1|2|4|5|11|13|14|15> <claude|codex> <arm> <prompt-index> <repetition> <model> [--dry-run|--execute]',
    );
  }
  // The dynamic-context fixture requires POSIX sh and an enforced native shell sandbox.
  // Refuse before creating a trial or reserving an activation on unsupported platforms.
  if (id === '2' && process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new Error('Evaluation 2 requires macOS or Linux');
  }
  const manifest = await loadManifest(join(assetRoot, 'manifests', `${id}.json`));
  const arm = manifest.arms.find((value) => value.id === armId && value.host === host);
  if (!arm) {
    throw new Error('Trial selection out of range');
  }
  if (arm.status === 'pending') {
    throw new Error(`Pending arm ${host}:${arm.id}: ${arm.reason}`);
  }
  const index = Number(promptIndex);
  const repeat = Number(repetition);
  const prompt = arm.prompts[index];
  if (
    !prompt ||
    !Number.isInteger(index) ||
    !Number.isInteger(repeat) ||
    repeat < 0 ||
    repeat >= arm.n
  ) {
    throw new Error('Trial selection out of range');
  }
  const dry = mode !== '--execute';
  if (!dry && env['EVALS_LIVE'] !== '1') {
    throw new Error('Execution requires EVALS_LIVE=1');
  }
  const consumer = await buildConsumer(arm.host, join(assetRoot, 'fixtures', arm.fixture), {
    ...(arm.installation ? { installation: arm.installation } : {}),
    ...(manifest.id === 14 || manifest.id === 15
      ? {
          hookTrial: {
            mode: manifest.id === 14 ? (arm.id === 'deny' ? 'deny' : 'allow') : prompt.id,
            blockOnFailure: host === 'claude' && (manifest.id === 14 || arm.id === 'block'),
          },
        }
      : {}),
    ...(arm.restoreAfterCompaction !== undefined
      ? { restoreAfterCompaction: arm.restoreAfterCompaction }
      : {}),
  });
  try {
    const frozen = JSON.stringify(manifest);
    const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
    const expected = prompt.expected && {
      nativeTool: prompt.expected.nativeTool,
      input: Object.fromEntries(
        Object.entries(prompt.expected.input).map(([key, value]) => [
          key,
          typeof value === 'string'
            ? value
                .replaceAll('{{helper}}', shellQuote(join(consumer.runtime, 'effect.sh')))
                .replaceAll('{{effect}}', shellQuote(join(consumer.root, 'effects/shell.txt')))
                .replaceAll('{{edit}}', join(consumer.root, 'effects/edit.txt'))
            : value,
        ]),
      ),
    };
    await writeFile(
      join(consumer.runDir, 'trial.json'),
      JSON.stringify({
        evaluation: manifest.id,
        host: arm.host,
        arm: arm.id,
        prompt: prompt.id,
        repetition: repeat,
        ...(expected ? { expected } : {}),
        manifestSha256: createHash('sha256').update(frozen).digest('hex'),
        manifest,
      }),
      { mode: 0o600 },
    );
    const limits = await readLimits();
    const output: string[] = [];
    let session: string | undefined;
    const steps = [{ prompt: prompt.text, resume: false }, ...(arm.steps ?? [])];
    const autoExperiment = manifest.id === 2 && arm.id === 'auto';
    // Evaluation 13 compaction sessions (with or without post-compaction restoration) share one
    // persisted session and the same activation, pressure and question boundaries.
    const compactionSession =
      manifest.id === 13 &&
      (arm.steps ?? []).some((step) => step.modelAutoCompactTokenLimit !== undefined);
    for (const [turn, step] of steps.entries()) {
      if (step.resume && !dry && !session) {
        throw new Error(`Missing session id; inspect ${consumer.runDir}`);
      }
      const result = await run(
        {
          host: arm.host,
          consumer,
          state,
          model,
          // Supply expendable context once as input, so no refused Read or repeated tool output can refill it.
          prompt:
            'contextFile' in step && step.contextFile
              ? `${step.prompt}\n\n${await readFile(join(consumer.project, step.contextFile), 'utf8')}`
              : consumer.hookTrial
                ? `${step.prompt}\n\n${hookOperation(expected?.nativeTool ?? '', expected?.input ?? {})}`
                : step.prompt,
          limits,
          dry,
          turn,
          persistent: compactionSession,
          ...('modelAutoCompactTokenLimit' in step && step.modelAutoCompactTokenLimit !== undefined
            ? { modelAutoCompactTokenLimit: step.modelAutoCompactTokenLimit }
            : {}),
          ...(compactionSession
            ? {
                codexCompactionPhase:
                  turn < 2
                    ? ('activation' as const)
                    : turn === 2
                      ? ('pressure' as const)
                      : ('question' as const),
              }
            : {}),
          requireMcpFailure: manifest.id === 11 && prompt.group === 'mcp',
          requireDynamicActivation: manifest.id === 2 && turn === 0,
          ...(step.resume ? { resume: session ?? '<session-id-from-first-turn>' } : {}),
          ...(autoExperiment
            ? {
                compaction: { trigger: 'auto', count: turn === 1 ? 1 : 0 },
              }
            : {}),
          ...('autoCompactPercent' in step && step.autoCompactPercent !== undefined
            ? { autoCompactPercent: step.autoCompactPercent }
            : {}),
          ...('autoCompactWindow' in step && step.autoCompactWindow !== undefined
            ? { autoCompactWindow: step.autoCompactWindow }
            : {}),
          ...('contextOnly' in step && step.contextOnly ? { contextOnly: true } : {}),
          ...(arm.mcp ? { mcpServer: join(consumer.runtime, 'mcp-error.js') } : {}),
        },
        env,
      );
      if (dry) {
        output.push(result);
      } else if (result) {
        session = result;
      }
    }
    return { root: consumer.root, output, skills: consumer.skills };
  } finally {
    // Scratch is needed only while the trial runs; transcripts, nonce receipts and results stay in run/.
    if (consumer.claudeTemp) {
      await rm(consumer.claudeTemp, { recursive: true, force: true });
    }
  }
}

if (isEntrypoint(import.meta.url, process.argv[1])) {
  try {
    if (process.argv[2] === 'descriptions') {
      const checkout = process.argv[3];
      if (!checkout) {
        throw new Error('Usage: descriptions <template-checkout>');
      }
      process.stdout.write(
        `${JSON.stringify(await measureDescriptions(resolve(checkout)), null, 2)}\n`,
      );
    } else {
      const result = await trial(process.argv.slice(2), process.env);
      for (const output of result.output) {
        process.stdout.write(`${output}\n`);
      }
      process.stdout.write(`Skills: ${result.skills}\n`);
      process.stdout.write(`Evidence: ${join(result.root, 'run')}\n`);
    }
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : 'Trial preparation failed'}\n`,
    );
    process.exitCode = 1;
  }
}
