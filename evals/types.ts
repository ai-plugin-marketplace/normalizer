/** Shared launch vocabulary. Evaluation code is private to this repository. */

/** Hosts whose command and isolation contracts are implemented. @internal */
export type Host = 'claude' | 'codex';

/** Independent trial storage; resumed turns share this home and no other trial does. @internal */
export interface IConsumer {
  readonly root: string;
  readonly project: string;
  readonly plugin: string;
  readonly home: string;
  readonly hostHome: string;
  readonly runDir: string;
  /** Owned runtime code is readable without exposing the repository or caller's dependencies. */
  readonly runtime: string;
  /** Short, separately owned shell scratch for Claude; never a shared system-session directory. */
  readonly claudeTemp?: string;
  /** Only this exact dynamic-context command may be preapproved for Claude. */
  readonly nonceScript?: string;
}

/** Hard runtime ceilings; Codex spending is bounded by its separately provisioned API key. @internal */
export interface ILimits {
  readonly claude: { readonly cap: number; readonly timeoutMs: number; readonly budgetUsd: number };
  readonly codex: { readonly cap: number; readonly timeoutMs: number };
}
