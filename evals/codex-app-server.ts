/** A single isolated app-server conversation and its unmodified host notifications. */
import { isRow } from './assertions.js';
import type { Row } from './assertions.js';

/** Inputs which are fixed before starting a thread. @internal */
export interface ICodexSessionOptions {
  readonly cwd: string;
  readonly home: string;
  readonly model: string;
  readonly prompt: string;
  readonly version: string;
  readonly apiKey: string;
}

/**
 * The protocol is request/reply JSONL with asynchronous notifications. Fail closed on an
 * unexpected server request or a mismatched identity; never approve a request implicitly.
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/app-server-protocol/src/protocol/v1.rs
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/app-server-protocol/src/protocol/v2/account.rs
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/app-server-protocol/src/protocol/v2/thread.rs
 * @see https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/app-server-protocol/src/protocol/v2/turn.rs
 * @internal
 */
export class CodexAppSession {
  private phase: 'new' | 'initialize' | 'login' | 'thread' | 'turn' | 'running' | 'done' = 'new';
  private threadId = '';
  private turnId = '';
  private modelId = '';
  private earlyCompletion: Row | undefined;
  public readonly notifications: Row[] = [];
  public constructor(private readonly options: ICodexSessionOptions) {}
  public get done(): boolean {
    return this.phase === 'done';
  }
  public get identity(): { threadId: string; turnId: string; modelId: string } {
    return { threadId: this.threadId, turnId: this.turnId, modelId: this.modelId };
  }
  public start(): Row {
    if (this.phase !== 'new') throw new Error('Session already started');
    this.phase = 'initialize';
    return {
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'normalizer-evals', title: null, version: this.options.version },
        capabilities: { experimentalApi: true },
      },
    };
  }
  public receive(message: unknown): Row[] {
    if (!isRow(message)) throw new Error('Invalid app-server message');
    if (typeof message['method'] === 'string') {
      if ('id' in message) throw new Error('Unexpected server request');
      this.notifications.push(message);
      if (message['method'] === 'turn/completed') {
        const p = message['params'];
        if (this.phase === 'turn') {
          if (this.earlyCompletion) throw new Error('Duplicate turn completion');
          this.earlyCompletion = message;
          return [];
        }
        if (
          this.phase !== 'running' ||
          !isRow(p) ||
          p['threadId'] !== this.threadId ||
          !isRow(p['turn']) ||
          p['turn']['id'] !== this.turnId ||
          p['turn']['status'] !== 'completed' ||
          p['turn']['error'] !== null
        )
          throw new Error('Unsuccessful or mismatched turn completion');
        this.phase = 'done';
      }
      return [];
    }
    if ('error' in message || !isRow(message['result']))
      throw new Error('App-server request failed');
    const result = message['result'];
    if (this.phase === 'initialize' && message['id'] === 1) {
      if (result['codexHome'] !== this.options.home || typeof result['userAgent'] !== 'string')
        throw new Error('Unexpected app-server home');
      this.phase = 'login';
      return [
        { method: 'initialized' },
        {
          id: 2,
          method: 'account/login/start',
          params: { type: 'apiKey', apiKey: this.options.apiKey },
        },
      ];
    }
    if (this.phase === 'login' && message['id'] === 2) {
      if (result['type'] !== 'apiKey') throw new Error('Unexpected login response');
      this.phase = 'thread';
      return [
        {
          id: 3,
          method: 'thread/start',
          params: {
            cwd: this.options.cwd,
            model: this.options.model,
            ephemeral: true,
            approvalPolicy: 'never',
            permissions: 'eval-trial',
            experimentalRawEvents: true,
            config: { bypass_hook_trust: true },
          },
        },
      ];
    }
    if (this.phase === 'thread' && message['id'] === 3) {
      if (
        !isRow(result['thread']) ||
        typeof result['thread']['id'] !== 'string' ||
        !result['thread']['id'] ||
        typeof result['model'] !== 'string' ||
        result['cwd'] !== this.options.cwd ||
        result['approvalPolicy'] !== 'never' ||
        !isRow(result['activePermissionProfile']) ||
        result['activePermissionProfile']['id'] !== 'eval-trial'
      )
        throw new Error('Unexpected thread configuration');
      this.threadId = result['thread']['id'];
      this.modelId = result['model'];
      this.phase = 'turn';
      return [
        {
          id: 4,
          method: 'turn/start',
          params: {
            threadId: this.threadId,
            input: [{ type: 'text', text: this.options.prompt, text_elements: [] }],
          },
        },
      ];
    }
    if (this.phase === 'turn' && message['id'] === 4) {
      if (
        !isRow(result['turn']) ||
        typeof result['turn']['id'] !== 'string' ||
        !result['turn']['id'] ||
        result['turn']['status'] !== 'inProgress'
      )
        throw new Error('Invalid turn response');
      this.turnId = result['turn']['id'];
      this.phase = 'running';
      if (this.earlyCompletion) {
        const completion = this.earlyCompletion;
        this.earlyCompletion = undefined;
        const p = completion['params'];
        if (
          !isRow(p) ||
          p['threadId'] !== this.threadId ||
          !isRow(p['turn']) ||
          p['turn']['id'] !== this.turnId ||
          p['turn']['status'] !== 'completed' ||
          p['turn']['error'] !== null
        )
          throw new Error('Unsuccessful or mismatched turn completion');
        this.phase = 'done';
      }
      return [];
    }
    throw new Error('Unexpected app-server response');
  }
}
