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
  /**
   * Directory the host discovers the fixture's skills from. It is inside `project` for Codex
   * project skills and outside it for plugin installations, so dry runs can state which applies.
   */
  readonly skills: string;
  /** Isolated side effects and hook configuration for before-tool trials. */
  readonly hookTrial?: { readonly mode: string; readonly blockOnFailure: boolean };
}

/**
 * Where a Codex trial exposes the fixture's skills. `project` places them in the workspace's
 * `.agents/skills/`; `plugin` installs them as a Codex plugin in the trial's isolated host home,
 * where workspace search cannot reach them. @internal
 */
type SkillInstallation = 'project' | 'plugin';

/** Arm-level choices that change what the builder installs, never how evidence is judged. @internal */
export interface IConsumerOptions {
  readonly installation?: SkillInstallation;
  /** Explicit experiment treatment; other consumer isolation remains unchanged. */
  readonly hookTrial?: { readonly mode: string; readonly blockOnFailure: boolean };
  /**
   * Dynamic-context fixtures re-surface the latest activation token on compact-source
   * `SessionStart` unless this is false. Activation projection is unaffected.
   */
  readonly restoreAfterCompaction?: boolean;
}

/** Hard runtime ceilings; Codex spending is bounded by its separately provisioned API key. @internal */
export interface ILimits {
  readonly claude: { readonly cap: number; readonly timeoutMs: number; readonly budgetUsd: number };
  readonly codex: { readonly cap: number; readonly timeoutMs: number };
}
