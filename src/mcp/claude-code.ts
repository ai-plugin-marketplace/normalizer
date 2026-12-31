/**
 * Claude Code's form of MCP servers: `mcpServers` in a plugin's `.mcp.json` or manifest, in a
 * project's `.mcp.json`, or in the user's `~/.claude.json`.
 *
 * @see https://code.claude.com/docs/en/mcp.md
 * @see https://code.claude.com/docs/en/plugins-reference.md
 */
import { z } from 'zod';

import { ENV_NAME, isAbsolutePath, literal, parts, simplify } from './model.js';
import type {
  McpLocation,
  McpServerDeclaration,
  McpStdioServer,
  McpText,
  McpTextPart,
} from './model.js';
import { compact, describeIssues, unmodelled } from './host-form.js';
import type { HostForm, WriteContext } from './host-form.js';
import type { ServerReport } from './report.js';

const PATH_VARIABLES = {
  'plugin-root': 'CLAUDE_PLUGIN_ROOT',
  'plugin-data': 'CLAUDE_PLUGIN_DATA',
  'project-dir': 'CLAUDE_PROJECT_DIR',
} as const;

/** `${NAME}`, `${NAME:-default}` or `${user_config.KEY}`. */
const REFERENCE =
  /\$\{(?:user_config\.([A-Za-z0-9_.-]+)|([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?)\}/g;

/** The path placeholders alone, for a field that a shell reads and expands itself. */
const PATH_REFERENCE = /\$\{(CLAUDE_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA|CLAUDE_PROJECT_DIR)\}/g;

/** The shortest `timeout` Claude Code applies, in milliseconds. */
const MINIMUM_TIMEOUT_MS = 1000;

/**
 * Credentials Claude Code replaces with an empty string in a remote server's `url` and `headers`.
 * These are the names its documentation lists as examples; the full set is not published.
 */
const WITHHELD_CREDENTIALS: ReadonlySet<string> = new Set([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'HTTPS_PROXY',
  'NPM_TOKEN',
]);

function pathPart(variable: string): McpTextPart | undefined {
  for (const [path, name] of Object.entries(PATH_VARIABLES)) {
    if (name === variable) return { path: path as keyof typeof PATH_VARIABLES };
  }
  return undefined;
}

function split(text: string, pattern: RegExp, toPart: (match: RegExpExecArray) => McpTextPart) {
  const found: McpTextPart[] = [];
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    found.push(text.slice(offset, match.index), toPart(match));
    offset = match.index + match[0].length;
  }
  return simplify([...found, text.slice(offset)]);
}

/**
 * Reads the references Claude Code expands in a value. Outside a plugin, only environment variables
 * are: `${user_config.KEY}` is plain text, and the path placeholders name variables like any other.
 */
function parseText(text: string, location: McpLocation): McpText {
  return split(text, REFERENCE, ([whole, option, name = '', fallback]) => {
    if (option !== undefined) return location === 'plugin' ? { option } : whole;
    if (fallback !== undefined) return { env: name, default: fallback };
    return (location === 'plugin' ? pathPart(name) : undefined) ?? { env: name };
  });
}

function parseHelper(text: string, location: McpLocation): McpText {
  if (location !== 'plugin') return text;
  return split(text, PATH_REFERENCE, ([, name = '']) => pathPart(name) ?? name);
}

function renderPart(part: McpTextPart): string {
  if (typeof part === 'string') return part;
  if ('path' in part) return `\${${PATH_VARIABLES[part.path]}}`;
  if ('option' in part) return `\${user_config.${part.option}}`;
  return part.default === undefined ? `\${${part.env}}` : `\${${part.env}:-${part.default}}`;
}

/** Writes a value, reporting plain text that Claude Code would read as a reference. */
function renderText(
  text: McpText,
  field: string,
  { location, require }: WriteContext,
  report: ServerReport,
): string {
  for (const part of parts(text)) {
    if (typeof part === 'string') continue;
    if ('path' in part) require(`text.${part.path}`, field);
    else if ('option' in part) require('text.user-option', field);
  }
  const rendered = parts(text).map(renderPart).join('');
  if (JSON.stringify(parseText(rendered, location)) === JSON.stringify(simplify(parts(text)))) {
    return rendered;
  }
  if (
    parts(text).some(
      (part) => typeof part === 'object' && 'env' in part && part.default?.includes('}'),
    )
  ) {
    report.blockers.push(
      `\`${field}\` has a default containing "}", which Claude Code cannot read`,
    );
  } else {
    report.differs(
      `\`${field}\` contains plain text in the form \${NAME}, which Claude Code replaces when that variable is set.`,
    );
  }
  return rendered;
}

const stringMap = z.record(z.string(), z.string());

const stdioSchema = z.looseObject({
  type: z.literal('stdio').optional(),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: stringMap.optional(),
  timeout: z.number().optional(),
});

const remoteSchema = z.looseObject({
  type: z.enum(['http', 'streamable-http', 'sse', 'ws']),
  url: z.string().min(1),
  headers: stringMap.optional(),
  headersHelper: z.string().min(1).optional(),
  timeout: z.number().optional(),
  oauth: z
    .looseObject({
      clientId: z.string().optional(),
      callbackPort: z.number().int().min(1).max(65535).optional(),
      scopes: z.string().optional(),
    })
    .optional(),
});

const TRANSPORTS = {
  http: 'streamable-http',
  'streamable-http': 'streamable-http',
  sse: 'sse',
  ws: 'websocket',
} as const;

const TYPES = { 'streamable-http': 'http', sse: 'sse', websocket: 'ws' } as const;

function mapText(values: Readonly<Record<string, string>> | undefined, location: McpLocation) {
  return (
    values &&
    Object.fromEntries(
      Object.entries(values).map(([name, value]) => [name, parseText(value, location)]),
    )
  );
}

/** The timeout, unless Claude Code would ignore it. */
function readTimeout(timeout: number | undefined, report: ServerReport): number | undefined {
  if (timeout === undefined || timeout >= MINIMUM_TIMEOUT_MS) return timeout;
  report.dropped('`timeout` is below 1000 milliseconds, which Claude Code ignores.');
  return undefined;
}

/** Reports credentials that Claude Code would blank, so that no other host is made to send them. */
function rejectWithheld(field: string, text: McpText, report: ServerReport): void {
  for (const part of parts(text)) {
    if (typeof part === 'object' && 'env' in part && WITHHELD_CREDENTIALS.has(part.env)) {
      report.invalid(
        `\`${field}\` refers to ${part.env}, which Claude Code withholds from remote servers. Copy it to a variable with a name of your own and refer to that.`,
      );
    }
  }
}

function read(
  raw: unknown,
  location: McpLocation,
  report: ServerReport,
): McpServerDeclaration | undefined {
  const type = z.looseObject({ type: z.unknown() }).safeParse(raw).data?.type;
  if (type === undefined || type === 'stdio') {
    const parsed = stdioSchema.safeParse(raw);
    if (!parsed.success) {
      report.invalid(
        `${describeIssues(parsed.error)}. Claude Code reads a server with no \`type\` as a local process, so a server with a \`url\` needs a \`type\`.`,
      );
      return undefined;
    }
    const { type: _type, command, args, env, timeout, ...rest } = parsed.data;
    return compact({
      transport: 'stdio' as const,
      command: parseText(command, location),
      args: args?.map((arg) => parseText(arg, location)),
      env: mapText(env, location),
      inheritEnv: true,
      toolTimeoutMs: readTimeout(timeout, report),
      extensions: unmodelled('claude', rest),
    });
  }

  const parsed = remoteSchema.safeParse(raw);
  if (!parsed.success) {
    report.invalid(`${describeIssues(parsed.error)}.`);
    return undefined;
  }
  const { type: kind, url, headers, headersHelper, timeout, oauth, ...rest } = parsed.data;
  const { clientId, callbackPort, scopes, ...oauthRest } = oauth ?? {};
  const server = compact({
    transport: TRANSPORTS[kind],
    url: parseText(url, location),
    headers: mapText(headers, location),
    headersHelper: headersHelper === undefined ? undefined : parseHelper(headersHelper, location),
    oauth:
      oauth && compact({ clientId, callbackPort, scopes: scopes?.split(/\s+/).filter(Boolean) }),
    toolTimeoutMs: readTimeout(timeout, report),
    extensions: unmodelled('claude', rest, oauthRest),
  });
  rejectWithheld('url', server.url, report);
  for (const [name, value] of Object.entries(server.headers ?? {})) {
    rejectWithheld(`headers.${name}`, value, report);
  }
  return server;
}

/** Resolves a relative path at the start of a value, or after its first `=`, against a directory. */
function resolveRelative(text: McpText, directory: McpText): McpText {
  const [first, ...rest] = parts(text);
  const match = typeof first === 'string' && /^([^=/]*=)?(\.\.?)(\/.*)?$/s.exec(first);
  if (!match) return text;
  const [, prefix = '', dots = '', tail = ''] = match;
  return simplify([prefix, ...parts(directory), dots === '..' ? '/..' : '', tail, ...rest]);
}

/**
 * Claude Code starts every server in the session's directory, so relative paths that depend on
 * another directory are written out in full.
 */
function withoutWorkingDirectory(server: McpStdioServer, report: ServerReport): McpStdioServer {
  const directory = server.workingDirectory;
  if (directory === undefined) return server;
  report.differs(
    "Claude Code runs it in the session's directory and has no setting for another one. Its command, and arguments and variables starting with `./` or `../`, were rewritten to full paths.",
    'Check that the server opens no other file by a relative path.',
  );
  const command = literal(server.command);
  const relative = command?.includes('/') === true && !isAbsolutePath(command);
  return {
    ...server,
    command: resolveRelative(
      relative && !command.startsWith('.') ? `./${command}` : server.command,
      directory,
    ),
    args: server.args?.map((arg) => resolveRelative(arg, directory)),
    env:
      server.env &&
      Object.fromEntries(
        Object.entries(server.env).map(([name, value]) => [
          name,
          resolveRelative(value, directory),
        ]),
      ),
  };
}

function write(
  declared: McpServerDeclaration,
  context: WriteContext,
  report: ServerReport,
): Record<string, unknown> {
  const { supports, require } = context;
  const renderMap = (field: string, values: Readonly<Record<string, McpText>> | undefined) =>
    values &&
    Object.fromEntries(
      Object.entries(values).map(([name, value]) => [
        name,
        renderText(value, `${field}.${name}`, context, report),
      ]),
    );

  let timeout =
    declared.toolTimeoutMs === undefined ? undefined : Math.ceil(declared.toolTimeoutMs);
  if (timeout !== undefined && timeout < MINIMUM_TIMEOUT_MS) {
    report.dropped(
      'the tool timeout is below 1000 milliseconds, the shortest Claude Code applies.',
    );
    timeout = undefined;
  }

  if (declared.transport === 'stdio') {
    const server = supports('stdio.working-directory')
      ? declared
      : withoutWorkingDirectory(declared, report);
    if (server.inheritEnv === false) {
      report.differs(
        "Claude Code passes the user's whole environment to it, not only the variables it lists.",
      );
    }
    for (const name of Object.keys(server.env ?? {})) {
      if (!ENV_NAME.test(name)) report.blockers.push(`\`env\` has an unusable variable name`);
    }
    return compact({
      command: renderText(server.command, 'command', context, report),
      args: server.args?.map((arg, index) =>
        renderText(arg, `args[${String(index)}]`, context, report),
      ),
      env: renderMap('env', server.env),
      timeout,
    });
  }

  if (declared.headersHelper !== undefined) {
    require('http.headers-helper', 'headersHelper');
    for (const part of parts(declared.headersHelper)) {
      if (typeof part === 'string') continue;
      if ('path' in part) require(`text.${part.path}`, 'headersHelper');
      if ('option' in part) {
        report.blockers.push('its `headersHelper` uses a user setting, which Claude Code rejects');
      }
    }
  }
  const checked = { url: declared.url, ...declared.headers };
  for (const [name, value] of Object.entries(checked)) {
    for (const part of parts(value)) {
      if (typeof part === 'object' && 'env' in part && WITHHELD_CREDENTIALS.has(part.env)) {
        report.blockers.push(`\`${name}\` refers to ${part.env}, which Claude Code sends as empty`);
      }
    }
  }
  const { clientId, callbackPort, scopes } = declared.oauth ?? {};
  return compact({
    type: TYPES[declared.transport],
    url: renderText(declared.url, 'url', context, report),
    headers: renderMap('headers', declared.headers),
    headersHelper: declared.headersHelper && parts(declared.headersHelper).map(renderPart).join(''),
    timeout,
    oauth: declared.oauth && compact({ clientId, callbackPort, scopes: scopes?.join(' ') }),
  });
}

/** Claude Code's reader and writer. */
export const claudeCodeForm: HostForm = {
  label: 'Claude Code',
  serversKey: { plugin: 'mcpServers', config: 'mcpServers' },
  read,
  write,
  modelledKeys: ['type', 'command', 'args', 'env', 'url', 'headers', 'headersHelper', 'timeout'],
};
