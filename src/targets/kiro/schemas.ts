/**
 * Zod schemas for the Kiro target.
 *
 * The Agent Plugins manifest adds Kiro's required activation metadata to the shared portable
 * schema. Legacy POWER.md and MCP configuration retain their separate Kiro contracts.
 *
 * Strictness policy:
 *   - `.loose()` is used on `kiroPowerMdFrontmatterSchema` because POWER.md frontmatter is
 *     free-form markdown context where authors may add platform-specific keys.
 *   - `.strict()` is used on `kiroAgentConfigSchema` because it is a generated file — unknown
 *     fields indicate a bug in the generator.
 *   - `kiroMcpConfigSchema` is strict at the top level; server entries are strict, accepting
 *     only the keys Kiro's MCP configuration reference documents for a local or remote server.
 *
 * schemaVersion: every top-level manifest schema accepts `schemaVersion` as an optional
 * unvalidated string per §9.4 and §12.2. Validators do not check it in v0.1.0; it is reserved
 * for future migrex adoption.
 *
 * @see docs/specs/architecture.md §3.4, §7.2, §9.4, §12.2, §13 Phase A
 */

import { z } from 'zod';

import { openPluginsManifestSchema } from '../agent-plugins-schemas.js';

/** Kiro requires activation metadata that is optional in portable Agent Plugins.
 * @see https://kiro.dev/docs/powers/create/#required-fields
 */
export const kiroPluginManifestSchema = openPluginsManifestSchema.extend({
  version: z.string(),
  description: z.string(),
  author: openPluginsManifestSchema.shape.author.unwrap().extend({ name: z.string() }),
  keywords: z.array(z.string()),
});

// ---------------------------------------------------------------------------
// Canonical Kiro tool names
// ---------------------------------------------------------------------------

/**
 * The canonical set of Kiro CLI tool names, derived from the CLAUDE_TO_KIRO_TOOLS mapping
 * in build-standalone.ts of the template repository.
 *
 * Stage 3's transform layer consumes this for tool-name validation. Exporting from the
 * schema module keeps the data colocated with the authoritative type definitions.
 */
export const KIRO_TOOL_NAMES = ['read', 'write', 'grep', 'glob', 'shell', 'delegate'] as const;

/** Union type of all valid Kiro CLI tool names. */
export type KiroToolName = (typeof KIRO_TOOL_NAMES)[number];

// ---------------------------------------------------------------------------
// kiroPowerMdFrontmatterSchema
// ---------------------------------------------------------------------------

/**
 * Schema for the YAML frontmatter of `POWER.md` — Kiro's plugin-level context file.
 *
 * Required fields are `name`, `description`, and `version`, mirroring the checks in
 * `validatePowerMdFrontmatter` in validate.ts of the template repository.
 *
 * NOTE: `.loose()` is intentional here — frontmatter is free-form Markdown context and
 * authors may add platform-specific keys (e.g. `tags`, `homepage`). The schema validates
 * the required minimum; unknown keys pass through.
 */
export const kiroPowerMdFrontmatterSchema = z
  .object({
    /** Reserved for future migrex adoption. Accepted but not validated in v0.1.0. */
    schemaVersion: z.string().optional(),

    /** Plugin name — must match the directory name. */
    name: z.string(),

    /** What this plugin does. */
    description: z.string(),

    /** Semantic version string. */
    version: z.string(),
  })
  .loose();

// ---------------------------------------------------------------------------
// kiroMcpConfigSchema
// ---------------------------------------------------------------------------

/**
 * Per-server options Kiro documents for both local and remote servers.
 *
 * `timeout` and `timeoutMs` are read by Kiro CLI only; the IDE ignores them. When both are set,
 * Kiro CLI uses `timeout`.
 *
 * @see https://kiro.dev/docs/mcp/configuration/
 */
const kiroMcpServerOptionsShape = {
  /** Whether the server is disabled (default: false). */
  disabled: z.boolean().optional(),

  /** Tool names to auto-approve without prompting; `"*"` auto-approves all tools. */
  autoApprove: z.array(z.string()).optional(),

  /** Tool names to omit when calling the agent. */
  disabledTools: z.array(z.string()).optional(),

  /** Kiro CLI connection timeout, in milliseconds. */
  timeout: z.number().optional(),

  /** Alternative spelling of `timeout` accepted by Kiro CLI; ignored when `timeout` is set. */
  timeoutMs: z.number().optional(),
};

/**
 * Environment variables for the server process. Values may reference `${VARIABLE_NAME}`, which
 * Kiro expands only for variables the user has approved.
 */
const kiroMcpEnvSchema = z.record(z.string(), z.string());

/**
 * A local Kiro MCP server: a process Kiro starts with `command` and talks to over stdio.
 *
 * `command` is what makes an entry local; Kiro has no `type` discriminator in `mcp.json`.
 * Strict so that a key Kiro does not document, or a remote-only key such as `url`, is rejected.
 */
const kiroMcpLocalServerSchema = z
  .object({
    /** The command to run the MCP server. */
    command: z.string(),

    /** Arguments to pass to the command. */
    args: z.array(z.string()).optional(),

    env: kiroMcpEnvSchema.optional(),

    ...kiroMcpServerOptionsShape,
  })
  .strict();

/**
 * OAuth settings for a remote server that requires authentication.
 *
 * Strict: these are the only keys Kiro documents for the `oauth` object.
 */
const kiroMcpOAuthSchema = z
  .object({
    /** Pre-registered OAuth client ID. When set, Kiro skips Dynamic Client Registration. */
    clientId: z.string().optional(),

    /** Client secret for servers that require one. Only meaningful alongside `clientId`. */
    clientSecret: z.string().optional(),

    /**
     * Loopback redirect URI for the OAuth callback (`http` on `127.0.0.1` or `localhost`). Kiro
     * accepts a full URL, `host:port` or `:port`, so the value is not checked as a URL here.
     */
    redirectUri: z.string().optional(),

    /** HTTPS URL of a hosted Client ID Metadata Document, used instead of client registration. */
    clientMetadataUrl: z.string().optional(),

    /** OAuth scopes to request from the authorization server. */
    oauthScopes: z.array(z.string()).optional(),

    /** Sign-in mode: browser sign-in (the default), organization sign-in, or Kiro's choice. */
    mode: z.enum(['browser', 'enterprise', 'auto']).optional(),
  })
  .strict();

/**
 * A remote Kiro MCP server: an HTTP endpoint Kiro connects to at `url`.
 *
 * `url` is what makes an entry remote. Strict so that a key Kiro does not document, or a
 * local-only key such as `command`, is rejected.
 */
const kiroMcpRemoteServerSchema = z
  .object({
    /** HTTPS endpoint for the remote MCP server (or an HTTP endpoint on localhost). */
    url: z.string(),

    /** Headers to pass to the MCP server during connection. */
    headers: z.record(z.string(), z.string()).optional(),

    env: kiroMcpEnvSchema.optional(),

    /** OAuth configuration for servers that require authentication. */
    oauth: kiroMcpOAuthSchema.optional(),

    /** OAuth scopes to request. */
    oauthScopes: z.array(z.string()).optional(),

    ...kiroMcpServerOptionsShape,
  })
  .strict();

/**
 * Schema for a single Kiro MCP server entry: either a local server (`command`) or a remote
 * server (`url`), never both.
 *
 * Modelled from Kiro's own MCP configuration reference, independently of Claude's `.mcp.json`
 * and of the Agent Plugins `mcp.json`: Kiro documents neither `$schema` nor a per-server `type`.
 *
 * @see https://kiro.dev/docs/mcp/configuration/
 */
const kiroMcpServerSchema = z.union([kiroMcpLocalServerSchema, kiroMcpRemoteServerSchema]);

/**
 * Schema for Kiro's `mcp.json`.
 *
 * Top-level `{ mcpServers: Record<string, KiroMcpServer> }`, where each server is local
 * (`command`) or remote (`url`). Strict at the top level.
 * `schemaVersion` accepted but not validated per §9.4 / §12.2.
 */
export const kiroMcpConfigSchema = z
  .object({
    /** Reserved for future migrex adoption. Accepted but not validated in v0.1.0. */
    schemaVersion: z.string().optional(),

    mcpServers: z.record(z.string(), kiroMcpServerSchema),
  })
  .strict();

// ---------------------------------------------------------------------------
// kiroAgentConfigSchema
// ---------------------------------------------------------------------------

/**
 * Schema for `.kiro/agents/<name>.json` — the Kiro agent configuration file produced by
 * `buildKiroAgentJson` in build-standalone.ts of the template repository.
 *
 * NOTE: `.strict()` is intentional — this is a generated file and unexpected fields indicate
 * a bug in the generator. Tool-name validation (`tools`, `allowedTools`) is intentionally
 * deferred to Stage 3's transform layer; the schema accepts any `string[]` here.
 *
 * Field sources (from buildKiroAgentJson):
 *   name            — string from frontmatter or filename
 *   description     — string from frontmatter or ""
 *   prompt          — trimmed body content
 *   mcpServers      — always {} at generation time
 *   tools           — translated Kiro tool names (string[])
 *   toolAliases     — always {}
 *   allowedTools    — always []
 *   resources       — always []
 *   hooks           — always {}
 *   toolsSettings   — always {}
 *   includeMcpJson  — always true
 *   model           — null or string from frontmatter
 */
export const kiroAgentConfigSchema = z
  .object({
    /** Reserved for future migrex adoption. Accepted but not validated in v0.1.0. */
    schemaVersion: z.string().optional(),

    /** Agent display name. */
    name: z.string(),

    /** What this agent does. */
    description: z.string(),

    /** The agent's system prompt (from the .md body). */
    prompt: z.string(),

    /** MCP server configuration. Opaque at this layer. */
    mcpServers: z.record(z.string(), z.unknown()),

    /**
     * Kiro tool names the agent may use. Accepted as unvalidated strings — the Kiro tool
     * enum is enforced in Stage 3's transform layer, not here.
     */
    tools: z.array(z.string()),

    /** Tool aliases. Opaque at this layer. */
    toolAliases: z.record(z.string(), z.unknown()),

    /**
     * Allowed tools list. Unvalidated strings per the same rationale as `tools`.
     */
    allowedTools: z.array(z.string()),

    /** Resource references. Opaque at this layer. */
    resources: z.array(z.unknown()),

    /** Hook configuration. Opaque at this layer. */
    hooks: z.record(z.string(), z.unknown()),

    /** Per-tool settings. Opaque at this layer. */
    toolsSettings: z.record(z.string(), z.unknown()),

    /** Whether to include the adjacent mcp.json file. */
    includeMcpJson: z.boolean(),

    /** Model hint, or null if not specified. */
    model: z.string().nullable(),
  })
  .strict();

export type KiroAgentConfig = z.infer<typeof kiroAgentConfigSchema>;
