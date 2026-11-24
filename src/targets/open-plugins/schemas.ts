/** Legacy marketplace schema and re-exports of the shared Agent Plugins schemas. */
import { z } from 'zod';
import { openPluginsNameSchema } from '../open-plugins-conformance.js';
export {
  isJsonObject,
  OPEN_PLUGINS_MANIFEST_SCHEMA,
  openPluginsManifestSchema,
  openPluginsMcpEnvelopeSchema,
  openPluginsMcpServerSchema,
  openPluginsMcpSchema,
} from '../agent-plugins-schemas.js';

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
