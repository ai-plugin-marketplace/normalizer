/** Bounded subprocess transport. It never prints child output or inherits the caller's environment. */
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

/** Captured evidence distinguishes a timeout from a host-reported failure. @internal */
export interface IProcessResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly outputLimit: boolean;
}
/** Execution constraints apply to help/version probes as well as paid invocations. @internal */
export interface IProcessOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
  /** One UTF-8 input message, closed after delivery; absence retains an ignored stdin. */
  readonly stdin?: string;
}
/** Redact before writing any child-derived content to disk, including split stream chunks. @internal */
export function redact(value: string, secrets: readonly string[]): string {
  for (const secret of secrets) {
    if (secret) {
      value = value.replaceAll(secret, '[REDACTED]');
    }
  }
  return value;
}
/**
 * Terminate the process group, then escalate so descendants cannot outlive a timed-out launch.
 * Capturing at most 32 MiB bounds memory and allows secrets to be redacted across chunk boundaries.
 * @internal
 */
export async function executeProcess(
  binary: string,
  argv: readonly string[],
  options: IProcessOptions,
): Promise<IProcessResult> {
  return new Promise((resolve, reject) => {
    const childOptions = {
      cwd: options.cwd,
      env: options.env,
      detached: process.platform !== 'win32',
    };
    const child =
      options.stdin === undefined
        ? spawn(binary, [...argv], { ...childOptions, stdio: ['ignore', 'pipe', 'pipe'] })
        : spawn(binary, [...argv], { ...childOptions, stdio: ['pipe', 'pipe', 'pipe'] });
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let timedOut = false;
    let outputLimit = false;
    let inputError: Error | undefined;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal: NodeJS.Signals): void => {
      if (child.pid) {
        try {
          if (process.platform !== 'win32') {
            process.kill(-child.pid, signal);
          } else {
            child.kill(signal);
          }
        } catch {
          /* The process group may have exited before the timer. */
        }
      }
    };
    const stop = (): void => {
      kill('SIGTERM');
      escalation ??= setTimeout(() => {
        kill('SIGKILL');
      }, 1000);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    const capture = (chunk: Buffer, isError: boolean): void => {
      bytes += chunk.length;
      if (bytes > 32 * 1024 * 1024) {
        outputLimit = true;
        stop();
        return;
      }
      if (isError) {
        stderr += stderrDecoder.write(chunk);
      } else {
        stdout += stdoutDecoder.write(chunk);
      }
    };
    child.stdout.on('data', (chunk: Buffer) => {
      capture(chunk, false);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      capture(chunk, true);
    });
    if (child.stdin) {
      // Writable.end queues the complete message with stream backpressure and then sends EOF.
      // Early exits may close the pipe; handle its error without losing a failing host's diagnostics.
      child.stdin.on('error', (error: Error) => {
        inputError = error;
      });
      child.stdin.end(options.stdin, 'utf8');
    }
    child.on('error', () => {
      clearTimeout(timer);
      if (escalation) {
        clearTimeout(escalation);
      }
      reject(new Error('Unable to start subprocess'));
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      // Kill any remaining descendants before canceling escalation, even if the parent exited first.
      if (timedOut || outputLimit) {
        kill('SIGKILL');
      }
      if (escalation) {
        clearTimeout(escalation);
      }
      if (inputError && exitCode === 0 && !timedOut && !outputLimit) {
        reject(new Error('Unable to deliver subprocess input'));
        return;
      }
      resolve({
        stdout: stdout + stdoutDecoder.end(),
        stderr: stderr + stderrDecoder.end(),
        exitCode,
        timedOut,
        outputLimit,
      });
    });
  });
}
