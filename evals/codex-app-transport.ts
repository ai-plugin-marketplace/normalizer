/** Bounded JSONL app-server transport; child output remains evidence even on protocol failure. */
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { CodexAppSession } from './codex-app-server.js';
import type { ICodexSessionOptions } from './codex-app-server.js';
import type { IProcessOptions, IProcessResult } from './transport.js';

/** A partial exchange never establishes a successful turn. @internal */
export interface ICodexAppResult extends IProcessResult {
  readonly session: CodexAppSession;
  readonly protocolError?: string;
}

/**
 * The same process-group and output limits as the ordinary transport bound host and descendants.
 * Complete stdout is retained so notifications cannot be reconstructed from a lossy projection.
 * @internal
 */
export async function executeCodexApp(
  binary: string,
  argv: readonly string[],
  options: IProcessOptions,
  sessionOptions: ICodexSessionOptions,
): Promise<ICodexAppResult> {
  return new Promise((resolve, reject) => {
    const session = new CodexAppSession(sessionOptions);
    const child = spawn(binary, [...argv], {
      cwd: options.cwd,
      env: options.env,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdoutDecoder = new StringDecoder('utf8');
    const stderrDecoder = new StringDecoder('utf8');
    let stdout = '';
    let stderr = '';
    let pending = '';
    let bytes = 0;
    let timedOut = false;
    let outputLimit = false;
    let protocolError: string | undefined;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const kill = (signal: NodeJS.Signals): void => {
      if (child.pid)
        try {
          if (process.platform === 'win32') child.kill(signal);
          else process.kill(-child.pid, signal);
        } catch {
          /* Already exited. */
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
    const send = (value: unknown): void => {
      child.stdin.write(`${JSON.stringify(value)}\n`);
    };
    child.stdin.on('error', () => {
      protocolError ??= 'Unable to deliver app-server input';
      stop();
    });
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 32 * 1024 * 1024) {
        outputLimit = true;
        stop();
        return;
      }
      const decoded = stdoutDecoder.write(chunk);
      stdout += decoded;
      pending += decoded;
      for (;;) {
        const index = pending.indexOf('\n');
        if (index < 0) break;
        const line = pending.slice(0, index);
        pending = pending.slice(index + 1);
        try {
          const message: unknown = JSON.parse(line);
          for (const request of session.receive(message)) send(request);
          if (session.done) child.stdin.end();
        } catch {
          protocolError ??= 'Invalid or unexpected app-server message';
          stop();
          break;
        }
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 32 * 1024 * 1024) {
        outputLimit = true;
        stop();
        return;
      }
      stderr += stderrDecoder.write(chunk);
    });
    child.on('error', () => {
      clearTimeout(timer);
      kill('SIGKILL');
      if (escalation) clearTimeout(escalation);
      reject(new Error('Unable to start subprocess'));
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      stdout += stdoutDecoder.end();
      stderr += stderrDecoder.end();
      if (pending.trim()) protocolError ??= 'Truncated app-server message';
      if (!session.done) protocolError ??= 'App-server ended before a successful turn';
      // The host owns its process group; descendants must not outlive either valid or invalid EOF.
      kill('SIGKILL');
      if (escalation) clearTimeout(escalation);
      resolve({
        stdout,
        stderr,
        exitCode,
        timedOut,
        outputLimit,
        session,
        ...(protocolError ? { protocolError } : {}),
      });
    });
    send(session.start());
  });
}
