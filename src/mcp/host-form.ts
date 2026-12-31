/**
 * What a host's reader and writer have in common.
 */
import type { z } from 'zod';

import type { McpFeature } from '../capability-grid/schema.js';
import type { McpHost, McpLocation, McpServerDeclaration } from './model.js';
import type { ServerReport } from './report.js';

/** What a writer may ask about the host it writes for. The answers come from the capability grid. */
export interface WriteContext {
  readonly location: McpLocation;
  /** Whether the host has the feature. */
  readonly supports: (feature: McpFeature) => boolean;
  /** Reports the server as unusable, naming the field that needs the feature, if the host lacks it. */
  readonly require: (feature: McpFeature, field: string) => boolean;
}

/** One host's own form of an MCP server. */
export interface HostForm {
  /** The host's name in messages. */
  readonly label: string;
  /** The key that holds the servers in the host's document. */
  readonly serversKey: Readonly<Record<McpLocation, string>>;
  /** Reads one server, or reports why it cannot be read. */
  readonly read: (
    raw: unknown,
    location: McpLocation,
    report: ServerReport,
  ) => McpServerDeclaration | undefined;
  /** Writes one server. The result is discarded when the report has blockers. */
  readonly write: (
    server: McpServerDeclaration,
    context: WriteContext,
    report: ServerReport,
  ) => Record<string, unknown>;
  /** Fields the model describes, which an extension therefore cannot set. */
  readonly modelledKeys: readonly string[];
}

type Compact<T> = {
  [K in keyof T]: Exclude<T[K], undefined> | (undefined extends T[K] ? undefined : never);
};

/** The object without the keys whose value is `undefined`. */
export function compact<T extends object>(value: T): Compact<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Compact<T>;
}

/** Fields a reader does not know, kept under the host that wrote them. */
export function unmodelled(
  host: McpHost,
  fields: Readonly<Record<string, unknown>>,
  oauth: Readonly<Record<string, unknown>> = {},
): McpServerDeclaration['extensions'] {
  const kept = { ...fields, ...(Object.keys(oauth).length === 0 ? {} : { oauth }) };
  return Object.keys(kept).length === 0 ? undefined : { [host]: kept };
}

/** A validation error as one line: where, and what was expected. It never quotes the value. */
export function describeIssues(error: z.ZodError): string {
  return error.issues
    .map(({ path, message }) => (path.length === 0 ? message : `\`${path.join('.')}\`: ${message}`))
    .join('; ');
}
