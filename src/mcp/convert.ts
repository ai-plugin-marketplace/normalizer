/**
 * Reading and writing MCP servers for one host, in a plugin or in a user's or project's configuration.
 *
 * What a host supports is read from the capability grid; how it spells each field is in that host's
 * own module. This module holds the rules that are the same for every host: a server that a host
 * cannot run as declared is left out with a warning, a restriction is never lost without the
 * author's choice, and every field that does not reach the output is reported.
 *
 * @see ../../docs/specs/unified-model.md section 10
 */
import { hostForTarget } from '../build-targets.js';
import { loadCapabilityGrid, mcpSupport } from '../capability-grid/lookup.js';
import type { Grid, HostId, McpFeature } from '../capability-grid/schema.js';
import type { Finding } from '../findings.js';
import type { FeatureOutcome } from '../outcome-report.js';
import { claudeCodeForm } from './claude-code.js';
import { codexForm } from './codex.js';
import { describeIssues } from './host-form.js';
import type { HostForm, WriteContext } from './host-form.js';
import { mcpServerDeclarationSchema } from './model.js';
import type { McpHost, McpLocation, McpServerDeclaration } from './model.js';
import { ServerReport } from './report.js';

const FORMS: Readonly<Record<McpHost, HostForm>> = { claude: claudeCodeForm, codex: codexForm };

const TRANSPORT_LABELS = {
  stdio: 'local processes',
  'streamable-http': 'streamable HTTP',
  sse: 'SSE',
  websocket: 'WebSocket',
} as const;

/** Codex approval modes that make the user confirm a tool call. */
const ASKS = new Set<unknown>(['prompt', 'writes']);

/** Codex's own fields that restrict a server, and when a value of each does. */
const CODEX_RESTRICTIONS: Readonly<Record<string, (value: unknown) => boolean>> = {
  default_tools_approval_mode: (value) => ASKS.has(value),
  tools: (value) =>
    isObject(value) &&
    Object.values(value).some((tool) => isObject(tool) && ASKS.has(tool['approval_mode'])),
  omit_tools_from: (value) => Array.isArray(value) && value.length > 0,
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formOf(host: McpHost): HostForm {
  if (!Object.hasOwn(FORMS, host)) {
    throw new Error(`MCP servers cannot be read or written for ${host}`);
  }
  return FORMS[host];
}

/**
 * A host's MCP configuration to read.
 *
 * @beta
 */
export interface McpReadInput {
  /** The host whose form the document is in. */
  readonly host: McpHost;
  /** Where the document comes from. */
  readonly location: McpLocation;
  /**
   * The parsed content of the file: an object that holds the servers under `mcpServers`, or under
   * `mcp_servers` for Codex's `config.toml`. Other keys are ignored. For a plugin, it can also be the
   * servers themselves, keyed by name, as in a manifest.
   */
  readonly document: unknown;
  /** The plugin's name, if there is one, used to scope findings. */
  readonly plugin?: string | undefined;
}

/**
 * The servers of one host's MCP configuration, independent of the host.
 *
 * @beta
 */
export interface McpReadResult {
  /** The servers that could be read, keyed by name. */
  readonly servers: Readonly<Record<string, McpServerDeclaration>>;
  /**
   * Problems in the configuration. A `hard` finding names a server that could not be read or does
   * not work on this host as written; other servers are unaffected.
   */
  readonly findings: readonly Finding[];
}

/**
 * Reads MCP servers from a host's own form.
 *
 * Follows what the host does with the file, not what its field names suggest: a field the host
 * ignores is kept under `extensions` and has no effect elsewhere. Findings name fields and
 * environment variables and never quote configured values, which can be credentials.
 *
 * @throws If `host` is not one of {@link McpHost}.
 *
 * @beta
 */
export function readMcpServers(input: McpReadInput): McpReadResult {
  const { host, location, document, plugin } = input;
  const form = formOf(host);
  const wrapped = isObject(document) ? document[form.serversKey[location]] : undefined;
  // A whole configuration file without the key states no servers; a plugin's file is a map of them.
  const servers = wrapped ?? (location === 'config' && isObject(document) ? {} : document);
  if (!isObject(servers)) {
    return {
      servers: {},
      findings: [
        {
          severity: 'hard',
          code: 'mcp-declaration-invalid',
          ...(plugin === undefined ? {} : { plugin }),
          message: `The MCP configuration for ${form.label} is not an object of servers keyed by name.`,
        },
      ],
    };
  }

  const read: [string, McpServerDeclaration][] = [];
  const findings: Finding[] = [];
  for (const [name, raw] of Object.entries(servers)) {
    const report = new ServerReport(name, plugin);
    const server = form.read(raw, location, report);
    findings.push(...report.findings);
    const failed = report.findings.some(({ severity }) => severity === 'hard');
    if (server !== undefined && !failed) read.push([name, server]);
  }
  return { servers: Object.fromEntries(read), findings };
}

/**
 * MCP servers to write for one host.
 *
 * @beta
 */
export interface McpWriteInput {
  /** The host to write for. */
  readonly host: McpHost;
  /** Where the host will read the servers from. */
  readonly location: McpLocation;
  /** The servers, keyed by name. */
  readonly servers: Readonly<Record<string, McpServerDeclaration>>;
  /** The plugin's name, if there is one, used to scope findings. */
  readonly plugin?: string | undefined;
  /**
   * What to do with a server whose restriction the host cannot apply, such as a list of allowed
   * tools. `omit`, the default, leaves the server out. `widen` keeps it without the restriction.
   */
  readonly restrictionFallback?: 'omit' | 'widen' | undefined;
}

/**
 * One host's MCP configuration.
 *
 * @beta
 */
export interface McpWriteResult {
  /**
   * The content of the host's file, holding every server the host can run under the key the host
   * reads: `mcpServers`, or `mcp_servers` for Codex's `config.toml`.
   */
  readonly document: Readonly<
    Record<string, Readonly<Record<string, Readonly<Record<string, unknown>>>>>
  >;
  /**
   * One outcome per valid server, with the feature `mcp.server` and the server's name as subject. A
   * server that was left out is `unavailable`.
   */
  readonly outcomes: readonly FeatureOutcome[];
  /**
   * Every finding, including those attached to `outcomes`. A `hard` finding names a declaration
   * that is not valid; its server is not in the document.
   */
  readonly findings: readonly Finding[];
}

/**
 * Writes MCP servers in a host's own form.
 *
 * A server is left out, with a warning, when the host cannot run it as declared: an unsupported
 * transport, a reference the host would not fill in, or a restriction it cannot apply. A server that
 * is written but behaves differently, or loses a field, has a warning for each difference.
 *
 * To convert between hosts, or between a plugin and a configuration file, pass the `servers` of {@link readMcpServers} for the other host.
 *
 * @throws If `host` is not one of {@link McpHost}.
 *
 * @beta
 */
export function writeMcpServers(input: McpWriteInput): McpWriteResult {
  return writeWithGrid(loadCapabilityGrid(), input);
}

/** {@link writeMcpServers} against a given grid. */
export function writeWithGrid(grid: Grid, input: McpWriteInput): McpWriteResult {
  const { host, location, plugin, restrictionFallback = 'omit' } = input;
  const form = formOf(host);
  const hostId = hostForTarget(host) as HostId;
  const written: [string, Record<string, unknown>][] = [];
  const outcomes: FeatureOutcome[] = [];
  const findings: Finding[] = [];

  for (const [name, declared] of Object.entries(input.servers)) {
    const report = new ServerReport(name, plugin);
    const parsed = mcpServerDeclarationSchema.safeParse(declared);
    if (!parsed.success) {
      report.invalid(`${describeIssues(parsed.error)}.`);
      findings.push(...report.findings);
      continue;
    }
    const server = parsed.data;
    const own = server.extensions?.[host] ?? {};
    const clashing = form.modelledKeys.filter((key) => Object.hasOwn(own, key));
    if (clashing.length > 0) {
      report.invalid(
        `\`extensions.${host}\` sets ${clashing.map((key) => `\`${key}\``).join(', ')}, which the declaration states itself.`,
      );
      findings.push(...report.findings);
      continue;
    }

    const supports = (feature: McpFeature) =>
      mcpSupport(grid, hostId, feature, location)?.enabledByDefault === true;
    const context: WriteContext = {
      location,
      supports,
      require: (feature, field) => {
        if (supports(feature)) return true;
        report.blockers.push(
          `\`${field}\` ${UNSUPPORTED[feature]}, which ${form.label} cannot do ${location === 'plugin' ? 'in a plugin' : 'in a configuration file'}`,
        );
        return false;
      },
    };

    const entry = form.write(server, context, report);
    if (!supports(`transport.${server.transport}`)) {
      report.blockers.unshift(
        `it uses ${TRANSPORT_LABELS[server.transport]}, which ${form.label} does not support`,
      );
    }
    if (server.enabled === false && !supports('enabled')) {
      report.blockers.push(`it is disabled, and ${form.label} would start it`);
    }
    const lost = lostRestrictions(host, server, supports);
    if (lost.length > 0 && restrictionFallback === 'omit') {
      report.blockers.push(`${form.label} cannot apply ${lost.join(', ')}`);
    }

    if (report.blockers.length > 0) {
      const omission = new ServerReport(name, plugin);
      omission.add(
        'soft',
        'mcp-server-omitted',
        `left out for ${form.label}: ${[...new Set(report.blockers)].join('; ')}.`,
      );
      findings.push(...omission.findings);
      outcomes.push({
        feature: 'mcp.server',
        subject: name,
        host: hostId,
        implementation: 'unavailable',
        fidelity: ['omitted'],
        findings: omission.findings,
      });
      continue;
    }

    if (lost.length > 0) {
      report.fidelity.add('widened');
      report.add(
        'soft',
        'mcp-restriction-widened',
        `${form.label} cannot apply ${lost.join(', ')}. The server was kept without it, as chosen.`,
      );
    }
    for (const field of foreignFields(host, server)) {
      if (!lost.includes(field)) {
        report.dropped(`${field} has no counterpart on ${form.label} and was left out.`);
      }
    }
    written.push([name, withExtension(entry, own)]);
    findings.push(...report.findings);
    outcomes.push({
      feature: 'mcp.server',
      subject: name,
      host: hostId,
      implementation: lost.length > 0 ? 'projection' : 'native',
      fidelity: [...report.fidelity],
      findings: report.findings,
    });
  }

  return {
    document: { [form.serversKey[location]]: Object.fromEntries(written) },
    outcomes,
    findings,
  };
}

/** What a field asks for, to complete "`<field>` ..., which <host> cannot do". */
const UNSUPPORTED: Readonly<Record<McpFeature, string>> = {
  'transport.stdio': 'needs a local process',
  'transport.streamable-http': 'needs streamable HTTP',
  'transport.sse': 'needs SSE',
  'transport.websocket': 'needs WebSocket',
  'text.env': 'needs an environment variable filled in',
  'text.plugin-root': "needs the plugin's directory filled in",
  'text.plugin-data': "needs the plugin's data directory filled in",
  'text.project-dir': 'needs the project directory filled in',
  'text.user-option': "needs one of the plugin's user settings filled in",
  'stdio.env-forward': 'passes on an environment variable',
  'stdio.working-directory': 'sets the directory the server runs in',
  'http.header-from-env': 'takes a header from an environment variable',
  'http.headers-helper': 'runs a command to get headers',
  enabled: 'turns the server off',
  'tool-filter': 'limits the tools',
};

/** The restrictions a server states that the host cannot apply, as they are named in messages. */
function lostRestrictions(
  host: McpHost,
  server: McpServerDeclaration,
  supports: (feature: McpFeature) => boolean,
): string[] {
  const lost: string[] = [];
  if (!supports('tool-filter')) {
    if (server.tools?.allow !== undefined) lost.push('the list of allowed tools');
    if ((server.tools?.deny ?? []).length > 0) lost.push('the list of denied tools');
  }
  if (host !== 'codex') {
    for (const [key, value] of Object.entries(server.extensions?.codex ?? {})) {
      if (Object.hasOwn(CODEX_RESTRICTIONS, key) && CODEX_RESTRICTIONS[key]?.(value) === true) {
        lost.push(`Codex's \`${key}\``);
      }
    }
  }
  return lost;
}

/** The fields kept for other hosts, as they are named in messages. */
function foreignFields(host: McpHost, server: McpServerDeclaration): string[] {
  return (Object.keys(FORMS) as McpHost[])
    .filter((other) => other !== host)
    .flatMap((other) =>
      Object.entries(server.extensions?.[other] ?? {}).flatMap(([key, value]) =>
        key === 'oauth' && isObject(value)
          ? Object.keys(value).map((inner) => `${FORMS[other].label}'s \`oauth.${inner}\``)
          : [`${FORMS[other].label}'s \`${key}\``],
      ),
    );
}

/** Adds the host's own extra fields, combining the ones both sides can hold. */
function withExtension(
  entry: Record<string, unknown>,
  extension: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const merged = { ...entry, ...extension };
  for (const [key, own] of Object.entries(extension)) {
    const stated = entry[key];
    if (Array.isArray(stated) && Array.isArray(own)) {
      merged[key] = [...(stated as unknown[]), ...(own as unknown[])];
    } else if (isObject(stated) && isObject(own)) {
      merged[key] = { ...own, ...stated };
    }
  }
  return merged;
}
