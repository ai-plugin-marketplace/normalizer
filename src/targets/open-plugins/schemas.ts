/**
 * Locally supported Agent Plugins manifest and MCP validation, plus the legacy marketplace shape.
 *
 * The tagged prose and official JSON Schemas define the portable format. Zod implements those
 * rules locally: loading never fetches a schema. Manifest parsing strips unknown fields and
 * ignores unsupported extension data; the filesystem validator reports the required warnings.
 * Marketplace validation is a separate legacy contract, outside the portable specification.
 *
 * @see https://agent-plugins.org/specification.md
 * @see https://github.com/agentplugins/agent-plugins-spec/blob/v1.0.0/spec/1.0.0.md
 * @see https://agent-plugins.org/schemas/1.0.0/plugin.schema.json
 * @see https://agent-plugins.org/schemas/1.0.0/mcp.schema.json
 */
import { z } from 'zod';

import { openPluginsNameSchema } from '../open-plugins-conformance.js';

/** Canonical format identifier, independent of this package's release version (§5.2). */
export const OPEN_PLUGINS_MANIFEST_SCHEMA =
  'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';

/** Canonical MCP format identifier for the same supported specification (§7.2.1). */
const OPEN_PLUGINS_MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';

/** JSON object predicate; arrays and null are not manifest objects. */
export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate JSON object entries without discarding names such as __proto__. Zod's record parser
 * omits that name; entry tuples retain it, and Object.fromEntries creates own data properties
 * rather than invoking a prototype setter. Keys and values still receive ordinary Zod validation.
 */
function jsonRecordSchema<T extends z.ZodType>(
  valueSchema: T,
  keySchema: z.ZodType<string> = z.string(),
) {
  return z.custom<Record<string, unknown>>(isJsonObject).transform((record, ctx) => {
    const entries: [string, z.output<T>][] = [];
    for (const [key, value] of Object.entries(record)) {
      const parsedKey = keySchema.safeParse(key);
      const parsedValue = valueSchema.safeParse(value);
      if (!parsedKey.success) {
        ctx.addIssue({ code: 'custom', path: [key], message: parsedKey.error.message });
      }
      if (!parsedValue.success) {
        ctx.addIssue({ code: 'custom', path: [key], message: parsedValue.error.message });
      }
      if (parsedKey.success && parsedValue.success) {
        entries.push([parsedKey.data, parsedValue.data]);
      }
    }
    return Object.fromEntries<z.output<T>>(entries);
  });
}

/** Closed optional author metadata; syntax beyond JSON types is advisory (§5.4). */
const manifestAuthorSchema = z
  .object({
    name: z.string().optional(),
    email: z.string().optional(),
    url: z.string().optional(),
  })
  .strict();

/**
 * Root plugin.json (§5): unknown top-level fields are stripped, never assigned semantics.
 * No extension namespaces are implemented here. Per §8.1 their values are not validated;
 * a non-object extensions field is ignored with a warning supplied by the validator.
 */
export const openPluginsManifestSchema = z.object({
  $schema: z.literal(OPEN_PLUGINS_MANIFEST_SCHEMA),
  name: openPluginsNameSchema,
  version: z.string().optional(),
  description: z.string().optional(),
  author: manifestAuthorSchema.optional(),
  homepage: z.string().optional(),
  repository: z.string().optional(),
  license: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  extensions: z.preprocess(
    (value) => (isJsonObject(value) ? value : undefined),
    z.record(z.string(), z.unknown()).optional(),
  ),
});

/**
 * Closed MCP transport variants (§7.2.1). Runtime endpoint, executable and containment semantics
 * are checked by the filesystem validator; arguments and environment values remain opaque.
 */
export const openPluginsMcpServerSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('stdio'),
      command: z.string().min(1),
      args: z.array(z.string()).optional(),
      env: jsonRecordSchema(
        z.string(),
        z
          .string()
          .refine(
            (key) => key !== 'PLUGIN_ROOT' && key !== 'PLUGIN_DATA',
            'reserved environment variable',
          ),
      ).optional(),
      cwd: z
        .string()
        .regex(/^(?:\.\/|\$\{PLUGIN_ROOT\}(?:\/|$)|\$\{PLUGIN_DATA\}(?:\/|$))/)
        .optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('streamable-http'),
      url: z.string().min(1),
      headers: jsonRecordSchema(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('sse'),
      url: z.string().min(1),
      headers: jsonRecordSchema(z.string()).optional(),
    })
    .strict(),
]);

/**
 * MCP document boundary (§7.2.2): validate the closed envelope independently so invalid server
 * entries do not conceal diagnostics for other entries or disable otherwise valid siblings.
 */
export const openPluginsMcpEnvelopeSchema = z
  .object({
    $schema: z.literal(OPEN_PLUGINS_MCP_SCHEMA),
    mcpServers: jsonRecordSchema(z.unknown()),
  })
  .strict();

/** Complete MCP shape from the official schema, useful for validating an entire document. */
export const openPluginsMcpSchema = openPluginsMcpEnvelopeSchema.extend({
  mcpServers: jsonRecordSchema(openPluginsMcpServerSchema),
});

/** Legacy marketplace sources retain their original lexical path contract. */
const relativePathSchema = z
  .string()
  .refine(
    (p) => !p.includes('\\') && p.startsWith('./') && !p.split('/').includes('..'),
    'path must be "./"-relative, POSIX-separated (no "\\"), with no ".." parent-traversal segments',
  );

/** Legacy marketplace author identity still requires a name; it is not manifest author metadata. */
const legacyMarketplaceAuthorSchema = z
  .object({ name: z.string(), email: z.string().optional(), url: z.string().optional() })
  .strict();

// ---------------------------------------------------------------------------
// openPluginsMarketplaceSchema — `marketplace.json`
// ---------------------------------------------------------------------------

/**
 * A single plugin entry in an Open Plugins `marketplace.json` (legacy marketplace contract): required `name` and a
 * `./`-relative `source` pointing at the plugin directory, plus optional metadata overrides. Strict
 * so unknown keys are rejected.
 */
const openPluginsMarketplaceEntrySchema = z
  .object({
    name: openPluginsNameSchema,
    source: relativePathSchema,
    description: z.string().optional(),
    version: z
      .string()
      .regex(/^\d+\.\d+\.\d+/, 'version must be a valid semver string')
      .optional(),
    author: legacyMarketplaceAuthorSchema.optional(),
    license: z.string().optional(),
    keywords: z.array(z.string()).optional(),
  })
  .strict();

/**
 * Schema for a repo-root `marketplace.json` (legacy marketplace contract).
 *
 * Required: `name` and `plugins[]` with at least one entry. Optional: top-level `owner`
 * `{ name, email?, url? }` and `metadata.pluginRoot` (default `"."`, so omission is legal). Strict
 * at the top level. This is the toolkit's authoring authority for the Open Plugins registry; the
 * generated registry (`buildOpenPluginsRegistry`) emits a subset of this shape.
 */
export const openPluginsMarketplaceSchema = z
  .object({
    /** Reserved for future migrex adoption. Accepted but not validated in v0.1.0. */
    schemaVersion: z.string().optional(),

    /** Marketplace name — the registry's top-level identity (legacy marketplace contract). Required. */
    name: z.string().min(1, 'marketplace name must not be empty'),

    /** Optional marketplace owner. */
    owner: legacyMarketplaceAuthorSchema.optional(),

    /** Optional metadata; `pluginRoot` defaults to `"."` when omitted. */
    metadata: z
      .object({
        pluginRoot: z.string().optional(),
      })
      .strict()
      .optional(),

    /** Plugin entries — at least one required (legacy marketplace contract). */
    plugins: z
      .array(openPluginsMarketplaceEntrySchema)
      .min(1, 'plugins[] must have at least one entry'),
  })
  .strict();
