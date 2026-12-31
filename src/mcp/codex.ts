/**
 * Codex's form of MCP servers: `mcpServers` in a plugin's `.mcp.json` or manifest, or `mcp_servers`
 * in a user's or project's `config.toml`.
 *
 * Codex expands nothing in these files. It offers a few dedicated fields instead: `env_vars` passes
 * variables on, `bearer_token_env_var` and `env_http_headers` take header values from variables, and
 * a relative `cwd` is resolved against the installed plugin, or in `config.toml` against the session's
 * directory.
 *
 * @see https://learn.chatgpt.com/docs/extend/mcp.md
 * @see https://github.com/openai/codex/blob/main/codex-rs/codex-mcp/src/plugin_config.rs
 * @see https://github.com/openai/codex/blob/main/codex-rs/config/src/mcp_types.rs
 */
import { z } from 'zod';

import { isAbsolutePath, literal, parts, simplify } from './model.js';
import type {
  McpLocation,
  McpRemoteServer,
  McpServerDeclaration,
  McpStdioServer,
  McpText,
  McpTextPart,
} from './model.js';
import { compact, describeIssues, unmodelled } from './host-form.js';
import type { HostForm, WriteContext } from './host-form.js';
import type { ServerReport } from './report.js';

const BEARER = 'Bearer ';

const stringMap = z.record(z.string(), z.string());
const strings = z.array(z.string());

const commonShape = {
  type: z.string().optional(),
  enabled: z.boolean().optional(),
  tool_timeout_sec: z.number().positive().optional(),
  enabled_tools: strings.optional(),
  disabled_tools: strings.optional(),
  scopes: strings.optional(),
};

const stdioSchema = z.looseObject({
  ...commonShape,
  command: z.string().min(1),
  args: strings.optional(),
  env: stringMap.optional(),
  env_vars: z
    .array(
      z.union([
        z.string(),
        z.strictObject({ name: z.string(), source: z.enum(['local', 'remote']).optional() }),
      ]),
    )
    .optional(),
  cwd: z.string().optional(),
});

const remoteSchema = z.looseObject({
  ...commonShape,
  url: z.string().min(1),
  http_headers: stringMap.optional(),
  env_http_headers: stringMap.optional(),
  bearer_token_env_var: z.string().optional(),
  http_headers_helper: z.string().min(1).optional(),
  auth: z.enum(['oauth', 'chatgpt', 'ema_auth']).optional(),
  oauth: z.record(z.string(), z.unknown()).optional(),
});

const oauthSchema = z.looseObject({
  client_id: z.string().optional(),
  callback_port: z.number().int().min(1).max(65535).optional(),
});

/** Fields that make Codex reject a server of the other transport. */
const REMOTE_ONLY = [
  'url',
  'bearer_token',
  'bearer_token_env_var',
  'http_headers',
  'env_http_headers',
  'http_headers_helper',
  'oauth',
  'oauth_resource',
  'auth',
];
const STDIO_ONLY = ['args', 'env', 'env_vars', 'cwd', 'bearer_token'];

const KNOWN_TYPES = ['stdio', 'http', 'streamable_http', 'streamable-http'];

/** In a plugin, Codex accepts either spelling of these OAuth fields and prefers underscores. */
const OAUTH_SPELLINGS: Readonly<Record<string, string>> = {
  clientId: 'client_id',
  clientSecret: 'client_secret',
  callbackUrl: 'callback_url',
  callbackPort: 'callback_port',
};

function normalizeOauth(raw: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const entries = Object.entries(raw);
  return Object.fromEntries([
    ...entries.flatMap(([key, value]) => {
      const spelled = OAUTH_SPELLINGS[key];
      return spelled === undefined ? [] : [[spelled, value]];
    }),
    ...entries.filter(([key]) => !Object.hasOwn(OAUTH_SPELLINGS, key)),
  ]) as Record<string, unknown>;
}

/** The directory a server runs in, or `undefined` for the session's own. */
function readDirectory(cwd: string | undefined, location: McpLocation): McpText | undefined {
  if (cwd === undefined || isAbsolutePath(cwd)) return cwd;
  const relative = cwd.replace(/^(?:\.\/+)+/, '').replace(/\/+$/, '');
  const isBase = relative === '' || relative === '.';
  if (location === 'config') return isBase ? undefined : relative;
  return isBase ? [{ path: 'plugin-root' }] : [{ path: 'plugin-root' }, `/${relative}`];
}

function readTools(allow: string[] | undefined, deny: string[] | undefined) {
  return allow === undefined && deny === undefined ? undefined : compact({ allow, deny });
}

/** The three header fields as one map, or `undefined` after reporting a header stated twice. */
function readHeaders(
  statics: Readonly<Record<string, string>> = {},
  fromEnv: Readonly<Record<string, string>> = {},
  bearer: string | undefined,
  report: ServerReport,
): McpRemoteServer['headers'] {
  const headers = new Map<string, readonly [string, McpText]>();
  for (const [name, value] of Object.entries(statics)) {
    headers.set(name.toLowerCase(), [name, value]);
  }
  for (const [name, env] of Object.entries(fromEnv)) {
    // Codex sends the static value when the variable is unset.
    const fallback = headers.get(name.toLowerCase())?.[1];
    headers.set(name.toLowerCase(), [
      name,
      [typeof fallback === 'string' ? { env, default: fallback } : { env }],
    ]);
  }
  if (bearer !== undefined) {
    if (headers.has('authorization')) {
      report.invalid('it sets the Authorization header and `bearer_token_env_var`.');
    }
    headers.set('authorization', ['Authorization', [BEARER, { env: bearer }]]);
  }
  return headers.size === 0 ? undefined : Object.fromEntries(headers.values());
}

function read(
  raw: unknown,
  location: McpLocation,
  report: ServerReport,
): McpServerDeclaration | undefined {
  const object = z.record(z.string(), z.unknown()).safeParse(raw);
  if (!object.success) {
    report.invalid('it is not an object.');
    return undefined;
  }
  // Codex reads a null field as an absent one.
  const fields = Object.fromEntries(
    Object.entries(object.data).filter(([, value]) => value !== null),
  );
  const stdio = 'command' in fields;
  const misplaced = (stdio ? REMOTE_ONLY : STDIO_ONLY).filter((key) => key in fields);
  if (misplaced.length > 0) {
    report.invalid(
      `Codex rejects ${misplaced.map((key) => `\`${key}\``).join(', ')} on a ${stdio ? 'local' : 'remote'} server.`,
    );
    return undefined;
  }

  if (stdio) {
    const parsed = stdioSchema.safeParse(fields);
    if (!parsed.success) {
      report.invalid(`${describeIssues(parsed.error)}.`);
      return undefined;
    }
    const { type, enabled, tool_timeout_sec, enabled_tools, disabled_tools, ...local } =
      parsed.data;
    const { command, args, env, env_vars = [], cwd, ...rest } = local;
    if (type !== undefined && type !== 'stdio') {
      report.differs('Codex ignores its `type` and starts it as a local process.');
    }
    const forwarded = env_vars
      .filter((entry) => typeof entry === 'string' || entry.source !== 'remote')
      .map((entry) => (typeof entry === 'string' ? entry : entry.name));
    const remote = env_vars.filter((e) => typeof e === 'object' && e.source === 'remote');
    const variables = {
      ...Object.fromEntries(forwarded.map((name) => [name, [{ env: name }]])),
      ...env,
    };
    return compact({
      transport: 'stdio' as const,
      command,
      args,
      env: Object.keys(variables).length === 0 ? undefined : variables,
      inheritEnv: false,
      workingDirectory: readDirectory(cwd, location),
      enabled,
      toolTimeoutMs: tool_timeout_sec === undefined ? undefined : tool_timeout_sec * 1000,
      tools: readTools(enabled_tools, disabled_tools),
      extensions: unmodelled('codex', {
        ...rest,
        ...(remote.length === 0 ? {} : { env_vars: remote }),
      }),
    });
  }

  const parsed = remoteSchema.safeParse(fields);
  if (!parsed.success) {
    report.invalid(`${describeIssues(parsed.error)}.`);
    return undefined;
  }
  const { type, enabled, tool_timeout_sec, enabled_tools, disabled_tools, ...distant } =
    parsed.data;
  const { url, http_headers, env_http_headers, bearer_token_env_var, ...further } = distant;
  const { http_headers_helper, scopes, oauth: rawOauth, ...rest } = further;
  if (rest.auth === 'ema_auth' && location === 'plugin') {
    report.invalid('Codex does not let a plugin use `auth: "ema_auth"`.');
    return undefined;
  }
  if (type !== undefined && (type === 'stdio' || !KNOWN_TYPES.includes(type))) {
    report.differs('Codex ignores its `type` and connects over streamable HTTP.');
  }

  const oauth = oauthSchema.safeParse(
    location === 'plugin' ? normalizeOauth(rawOauth) : (rawOauth ?? {}),
  );
  if (!oauth.success) {
    report.invalid(`\`oauth\`: ${describeIssues(oauth.error)}.`);
    return undefined;
  }
  const { client_id: clientId, callback_port: callbackPort, ...oauthRest } = oauth.data;
  const modelled = compact({ clientId, callbackPort, scopes });
  return compact({
    transport: 'streamable-http' as const,
    url,
    headers: readHeaders(http_headers, env_http_headers, bearer_token_env_var, report),
    headersHelper: http_headers_helper,
    oauth: Object.keys(modelled).length === 0 ? undefined : modelled,
    enabled,
    toolTimeoutMs: tool_timeout_sec === undefined ? undefined : tool_timeout_sec * 1000,
    tools: readTools(enabled_tools, disabled_tools),
    extensions: unmodelled('codex', rest, oauthRest),
  });
}

function isPluginRoot(part: McpTextPart | undefined): boolean {
  return typeof part === 'object' && 'path' in part && part.path === 'plugin-root';
}

/** The variable a value consists of, when it is nothing but one reference. */
function soleVariable(text: McpText) {
  const all = parts(simplify(parts(text)));
  const [only] = all;
  return all.length === 1 && typeof only === 'object' && 'env' in only ? only : undefined;
}

/** Writes a value of a server that runs in the plugin's directory. Codex expands no other reference. */
function render(text: McpText, field: string, { require }: WriteContext): string {
  return parts(text)
    .map((part) => {
      if (typeof part === 'string') return part;
      if (isPluginRoot(part)) return '.';
      if ('path' in part) require(`text.${part.path}`, field);
      else require('option' in part ? 'text.user-option' : 'text.env', field);
      return '';
    })
    .join('');
}

/**
 * Writes the values of a local server. A reference to the plugin's directory becomes a relative
 * path, which works because the server is then started in that directory.
 */
function writeStdio(
  server: McpStdioServer,
  context: WriteContext,
  report: ServerReport,
): Record<string, unknown> {
  const { require } = context;
  const { command, args = [], env = {}, workingDirectory } = server;
  const texts = [command, ...args, ...Object.values(env)];
  const usesRoot = texts.some((text) => parts(text).some(isPluginRoot));

  let cwd: string | undefined;
  if (workingDirectory !== undefined && require('stdio.working-directory', 'workingDirectory')) {
    const [first, ...rest] = parts(workingDirectory);
    const tail = literal(rest);
    if (isPluginRoot(first) && tail !== undefined) {
      cwd = `.${tail}`;
    } else {
      cwd = literal(workingDirectory);
      if (cwd === undefined) {
        report.blockers.push('Codex cannot fill in its working directory');
      } else if (context.location === 'plugin' && !isAbsolutePath(cwd)) {
        report.blockers.push(
          "its working directory is relative to the session's, and Codex would resolve it in the plugin",
        );
      }
    }
  }
  if (usesRoot && require('text.plugin-root', 'the plugin directory')) {
    if (workingDirectory === undefined) {
      if (texts.some((text) => /^(?:[^=/]*=)?\.\.?(?:\/|$)/.test(literal(text) ?? ''))) {
        report.blockers.push(
          "it uses paths relative to both the plugin's directory and the session's, and Codex can resolve only one of them",
        );
      }
      cwd = '.';
      report.differs(
        "Codex has no placeholder for the plugin's directory. It is started there instead of in the session's directory, and paths into the plugin are relative.",
        'Check that the server does not rely on its working directory to find the project.',
      );
    } else if (cwd !== '.') {
      report.blockers.push(
        "it refers to the plugin's directory from another working directory, which Codex cannot express",
      );
    }
  }

  const forwarded: string[] = [];
  const fixed: [string, string][] = [];
  for (const [name, value] of Object.entries(env)) {
    const variable = soleVariable(value);
    if (variable?.env === name && variable.default === undefined) {
      if (require('stdio.env-forward', `env.${name}`)) forwarded.push(name);
    } else {
      fixed.push([name, render(value, `env.${name}`, context)]);
    }
  }
  if (server.inheritEnv === true) {
    report.differs(
      "Codex passes it only a few basic variables and the ones it lists, not the rest of the user's environment or Claude Code's own `CLAUDE_*` variables.",
      'List each variable the server reads, for example "env": { "TOKEN": "${TOKEN}" } in Claude Code\'s form.',
    );
  }
  return compact({
    command: render(command, 'command', context),
    args: server.args?.map((arg, index) => render(arg, `args[${String(index)}]`, context)),
    env: fixed.length === 0 ? undefined : Object.fromEntries(fixed),
    env_vars: forwarded.length === 0 ? undefined : forwarded,
    cwd,
  });
}

/** Writes a field Codex takes literally, rejecting every reference in it. */
function plain(text: McpText, field: string, context: WriteContext, report: ServerReport): string {
  if (parts(text).some(isPluginRoot)) {
    report.blockers.push(
      `\`${field}\` refers to the plugin's directory, which Codex cannot fill in there`,
    );
  }
  return render(text, field, context);
}

function writeRemote(
  server: McpRemoteServer,
  context: WriteContext,
  report: ServerReport,
): Record<string, unknown> {
  const statics: [string, string][] = [];
  const fromEnv: [string, string][] = [];
  let bearer: string | undefined;
  for (const [name, value] of Object.entries(server.headers ?? {})) {
    const field = `headers.${name}`;
    const all = parts(simplify(parts(value)));
    const [scheme, token] = all;
    const variable = soleVariable(value);
    if (variable !== undefined) {
      if (!context.require('http.header-from-env', field)) continue;
      fromEnv.push([name, variable.env]);
      if (variable.default !== undefined) statics.push([name, variable.default]);
    } else if (
      name.toLowerCase() === 'authorization' &&
      all.length === 2 &&
      scheme === BEARER &&
      typeof token === 'object' &&
      'env' in token &&
      token.default === undefined
    ) {
      if (context.require('http.header-from-env', field)) bearer = token.env;
    } else {
      statics.push([name, plain(value, field, context, report)]);
    }
  }

  let helper: string | undefined;
  if (server.headersHelper !== undefined) {
    if (context.require('http.headers-helper', 'headersHelper')) {
      helper = plain(server.headersHelper, 'headersHelper', context, report);
      if (/\bCLAUDE_[A-Z]/.test(helper)) {
        report.blockers.push('its `headersHelper` reads variables that only Claude Code sets');
      }
      report.differs(
        "Codex runs its `headersHelper` in the session's directory, with only a few basic environment variables.",
        'Give the helper as an absolute path or a command on PATH.',
      );
    }
  }

  const { clientId, callbackPort, scopes } = server.oauth ?? {};
  const inPlugin = context.location === 'plugin';
  const oauth = inPlugin
    ? compact({ clientId, callbackPort })
    : compact({ client_id: clientId, callback_port: callbackPort });
  return compact({
    // `config.toml` has no such field, and Codex warns about it there.
    type: inPlugin ? 'http' : undefined,
    url: plain(server.url, 'url', context, report),
    http_headers: statics.length === 0 ? undefined : Object.fromEntries(statics),
    env_http_headers: fromEnv.length === 0 ? undefined : Object.fromEntries(fromEnv),
    bearer_token_env_var: bearer,
    http_headers_helper: helper,
    oauth: Object.keys(oauth).length === 0 ? undefined : oauth,
    scopes,
  });
}

function write(
  server: McpServerDeclaration,
  context: WriteContext,
  report: ServerReport,
): Record<string, unknown> {
  return compact({
    ...(server.transport === 'stdio'
      ? writeStdio(server, context, report)
      : writeRemote(server, context, report)),
    enabled: server.enabled,
    tool_timeout_sec: server.toolTimeoutMs === undefined ? undefined : server.toolTimeoutMs / 1000,
    enabled_tools: server.tools?.allow,
    disabled_tools: server.tools?.deny,
  });
}

/** Codex's reader and writer. */
export const codexForm: HostForm = {
  label: 'Codex',
  serversKey: { plugin: 'mcpServers', config: 'mcp_servers' },
  read,
  write,
  modelledKeys: [
    'type',
    'command',
    'args',
    'env',
    'cwd',
    'url',
    'http_headers',
    'env_http_headers',
    'bearer_token_env_var',
    'bearer_token',
    'http_headers_helper',
    'scopes',
    'enabled',
    'tool_timeout_sec',
    'enabled_tools',
    'disabled_tools',
  ],
};
