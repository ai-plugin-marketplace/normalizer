/** One explicitly selected trial per invocation; the default path only describes launches. */
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntrypoint } from './entrypoint.js';
import { buildConsumer } from './builder.js';
import { readLimits } from './caps.js';
import { measureDescriptions } from './descriptions.js';
import { loadManifest } from './manifest.js';
import { assetRoot } from './paths.js';
import { run } from './runner.js';

/** A returned path preserves trial evidence even for dry-run inspection. @internal */
export interface ITrialResult {
  readonly root: string;
  readonly output: readonly string[];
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
  const [id, armId, promptIndex, repetition, model, mode] = args;
  if (args.length > 6 || (mode !== undefined && mode !== '--dry-run' && mode !== '--execute')) {
    throw new Error('Unknown trial flag');
  }
  if (!id || !/^(1|2|4|5|11)$/.test(id) || !armId || !model) {
    throw new Error(
      'Usage: trial <1|2|4|5|11> <arm> <prompt-index> <repetition> <model> [--dry-run|--execute]',
    );
  }
  const manifest = await loadManifest(join(assetRoot, 'manifests', `${id}.json`));
  const arm = manifest.arms.find((value) => value.id === armId);
  const index = Number(promptIndex);
  const repeat = Number(repetition);
  const prompt = arm?.prompts[index];
  if (
    !arm ||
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
  const consumer = await buildConsumer(manifest.host, join(assetRoot, 'fixtures', arm.fixture));
  const frozen = JSON.stringify(manifest);
  await writeFile(
    join(consumer.runDir, 'trial.json'),
    JSON.stringify({
      evaluation: manifest.id,
      arm: arm.id,
      prompt: prompt.id,
      repetition: repeat,
      manifestSha256: createHash('sha256').update(frozen).digest('hex'),
      manifest,
    }),
    { mode: 0o600 },
  );
  const limits = await readLimits();
  const output: string[] = [];
  let session: string | undefined;
  const steps = [{ prompt: prompt.text, resume: false }, ...(arm.steps ?? [])];
  for (const [turn, step] of steps.entries()) {
    if (step.resume && !dry && !session) {
      throw new Error(`Missing session id; inspect ${consumer.runDir}`);
    }
    const result = await run(
      {
        host: manifest.host,
        consumer,
        state,
        model,
        prompt: step.prompt,
        limits,
        dry,
        turn,
        ...(step.resume ? { resume: session ?? '<session-id-from-first-turn>' } : {}),
        ...(arm.autoCompactPercent !== undefined
          ? { autoCompactPercent: arm.autoCompactPercent }
          : {}),
        ...(arm.allowedTools ? { allowedTools: arm.allowedTools } : {}),
        ...(arm.sandbox ? { sandbox: arm.sandbox } : {}),
        ...(arm.mcp
          ? { mcpServer: fileURLToPath(new URL('./mcp-error.js', import.meta.url)) }
          : {}),
      },
      env,
    );
    if (dry) {
      output.push(result);
    } else if (result) {
      session = result;
    }
  }
  return { root: consumer.root, output };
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
      process.stdout.write(`Evidence: ${join(result.root, 'run')}\n`);
    }
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : 'Trial preparation failed'}\n`,
    );
    process.exitCode = 1;
  }
}
