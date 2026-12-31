/**
 * What a reader or writer has to say about one server, collected while it works.
 */
import type { Finding, FindingCode } from '../findings.js';
import type { FidelityOutcome } from '../outcome.js';

/** The findings about one server, all scoped to one plugin. */
export class ServerReport {
  readonly findings: Finding[] = [];
  /** Why the server cannot be used on this host at all, in the order found. */
  readonly blockers: string[] = [];
  readonly fidelity = new Set<Exclude<FidelityOutcome, 'omitted'>>();

  constructor(
    readonly server: string,
    private readonly plugin: string | undefined,
  ) {}

  /**
   * Adds a finding. Messages name fields and variables and never quote a configured value, because
   * values can be credentials.
   */
  add(severity: Finding['severity'], code: FindingCode, message: string, hint?: string): void {
    this.findings.push({
      severity,
      code,
      ...(this.plugin === undefined ? {} : { plugin: this.plugin }),
      message: `MCP server "${this.server}": ${message}`,
      ...(hint === undefined ? {} : { hint }),
    });
  }

  /** The file or declaration does not describe a server. */
  invalid(message: string): void {
    this.add('hard', 'mcp-declaration-invalid', message);
  }

  /** The server is carried, but behaves differently. */
  differs(message: string, hint?: string): void {
    this.fidelity.add('weaker');
    this.add('soft', 'mcp-server-differs', message, hint);
  }

  /** A field has no counterpart and is left out. */
  dropped(message: string): void {
    this.fidelity.add('weaker');
    this.add('soft', 'mcp-field-dropped', message);
  }
}
