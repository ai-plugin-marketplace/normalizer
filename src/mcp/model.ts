/**
 * The host-neutral form of a plugin's MCP servers.
 *
 * Every host spells the same server differently. A reader turns a host's file into this form and a
 * writer turns this form into a host's file, so a conversion between two hosts is a read followed by
 * a write, and an author can also state servers in this form directly.
 *
 * Text that a host fills in when it starts a server is held as parts, not as one string. Hosts
 * disagree about whether `${NAME}` is a reference or plain text, so a string here is always plain
 * text and a reference is always an object.
 *
 * @see ../../docs/specs/unified-model.md section 10
 */
import { z } from 'zod';

/**
 * The hosts whose MCP configuration can be read and written, named as build targets are.
 *
 * @beta
 */
export type McpHost = 'claude' | 'codex';

/**
 * Where a host reads the servers from: an installed plugin, or the configuration of a user or a
 * project. A host treats the same entry differently in the two; for example, only a plugin has a
 * directory of its own.
 *
 * @beta
 */
export type McpLocation = 'plugin' | 'config';

/**
 * One piece of a value: plain text, or something the host supplies when it starts the server.
 *
 * - `{ env }`: an environment variable of the user's, with an optional `default` for when it is unset.
 * - `{ path }`: a directory the host knows: the installed plugin, its data directory, or the
 *   project the session was started in.
 * - `{ option }`: a setting the host asks the plugin's user for (Claude Code's `userConfig`).
 *
 * @beta
 */
export type McpTextPart =
  | string
  | { readonly env: string; readonly default?: string | undefined }
  | { readonly path: 'plugin-root' | 'plugin-data' | 'project-dir' }
  | { readonly option: string };

/**
 * A value of a server's configuration. A plain string is literal text, also where it looks like a
 * reference in some host's syntax.
 *
 * @beta
 */
export type McpText = string | readonly McpTextPart[];

/**
 * What every server can state, whatever its transport.
 *
 * @beta
 */
export interface McpServerCommon {
  /** `false` keeps the server in the configuration without starting it. Defaults to `true`. */
  readonly enabled?: boolean | undefined;
  /** The longest one tool call may take, in milliseconds. */
  readonly toolTimeoutMs?: number | undefined;
  /** Which of the server's tools may be used. `deny` applies after `allow`. */
  readonly tools?:
    | {
        readonly allow?: readonly string[] | undefined;
        readonly deny?: readonly string[] | undefined;
      }
    | undefined;
  /**
   * Fields of one host's own form that this model does not describe, as that host spells them. They
   * are written back for that host, and reported when the server is written for another.
   */
  readonly extensions?:
    | {
        readonly claude?: Readonly<Record<string, unknown>> | undefined;
        readonly codex?: Readonly<Record<string, unknown>> | undefined;
      }
    | undefined;
}

/**
 * A server the host starts as a local process.
 *
 * @beta
 */
export interface McpStdioServer extends McpServerCommon {
  readonly transport: 'stdio';
  /** The executable. A relative path is resolved against `workingDirectory`. */
  readonly command: McpText;
  readonly args?: readonly McpText[] | undefined;
  /** Variables set for the server. `{ TOKEN: [{ env: 'TOKEN' }] }` passes on the user's own `TOKEN`. */
  readonly env?: Readonly<Record<string, McpText>> | undefined;
  /**
   * Whether the server also receives the rest of the user's environment. When absent, the server
   * does not depend on the answer and a difference between hosts is not reported.
   */
  readonly inheritEnv?: boolean | undefined;
  /**
   * Where the server runs: an absolute path, a path that starts with a `{ path }` part, or a path
   * relative to the directory the session runs in. Absent means that directory itself.
   */
  readonly workingDirectory?: McpText | undefined;
}

/**
 * A server the host connects to.
 *
 * @beta
 */
export interface McpRemoteServer extends McpServerCommon {
  readonly transport: 'streamable-http' | 'sse' | 'websocket';
  readonly url: McpText;
  readonly headers?: Readonly<Record<string, McpText>> | undefined;
  /** A shell command that prints a JSON object of further headers. */
  readonly headersHelper?: McpText | undefined;
  readonly oauth?:
    | {
        readonly clientId?: string | undefined;
        readonly callbackPort?: number | undefined;
        readonly scopes?: readonly string[] | undefined;
      }
    | undefined;
}

/**
 * One MCP server, independent of any host.
 *
 * @beta
 */
export type McpServerDeclaration = McpStdioServer | McpRemoteServer;

/**
 * Environment variable names every host can refer to.
 */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const envNameSchema = z.string().regex(ENV_NAME, 'expected an environment variable name');

const textPartSchema = z.union([
  z.string(),
  z.strictObject({ env: envNameSchema, default: z.string().optional() }),
  z.strictObject({ path: z.enum(['plugin-root', 'plugin-data', 'project-dir']) }),
  z.strictObject({ option: z.string().regex(/^[A-Za-z0-9_.-]+$/) }),
]);

const textSchema = z.union([z.string(), z.array(textPartSchema)]);

/** Text that names something, so it cannot be empty. */
const requiredTextSchema = textSchema.refine((text) => text.length > 0, 'must not be empty');

const commonShape = {
  enabled: z.boolean().optional(),
  toolTimeoutMs: z.number().positive().optional(),
  tools: z
    .strictObject({ allow: z.array(z.string()).optional(), deny: z.array(z.string()).optional() })
    .optional(),
  extensions: z
    .strictObject({
      claude: z.record(z.string(), z.unknown()).optional(),
      codex: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
};

/** Validates one server stated by an author. */
export const mcpServerDeclarationSchema: z.ZodType<McpServerDeclaration> = z.discriminatedUnion(
  'transport',
  [
    z.strictObject({
      transport: z.literal('stdio'),
      command: requiredTextSchema,
      args: z.array(textSchema).optional(),
      env: z.record(z.string(), textSchema).optional(),
      inheritEnv: z.boolean().optional(),
      workingDirectory: requiredTextSchema.optional(),
      ...commonShape,
    }),
    z.strictObject({
      transport: z.enum(['streamable-http', 'sse', 'websocket']),
      url: requiredTextSchema,
      headers: z.record(z.string(), textSchema).optional(),
      headersHelper: requiredTextSchema.optional(),
      oauth: z
        .strictObject({
          clientId: z.string().optional(),
          callbackPort: z.number().int().min(1).max(65535).optional(),
          scopes: z.array(z.string()).optional(),
        })
        .optional(),
      ...commonShape,
    }),
  ],
);

/** The parts of a value, with plain text as a single part. */
export function parts(text: McpText): readonly McpTextPart[] {
  return typeof text === 'string' ? [text] : text;
}

/** The value as plain text, or `undefined` when the host has something to fill in. */
export function literal(text: McpText): string | undefined {
  const all = parts(text);
  return all.every((part) => typeof part === 'string') ? all.join('') : undefined;
}

/** The simplest equal value: neighbouring text joined, and a plain string where nothing is filled in. */
export function simplify(all: readonly McpTextPart[]): McpText {
  const joined: McpTextPart[] = [];
  for (const part of all) {
    const last = joined.at(-1);
    if (typeof part === 'string' && typeof last === 'string') {
      joined[joined.length - 1] = last + part;
    } else if (part !== '') {
      joined.push(part);
    }
  }
  return literal(joined) ?? joined;
}

/** Whether a path is absolute on POSIX or Windows. */
export function isAbsolutePath(text: string): boolean {
  return /^(?:[\\/]|[A-Za-z]:[\\/])/.test(text);
}
