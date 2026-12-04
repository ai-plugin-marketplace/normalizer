/**
 * The plugin manifest fields shared by the vendor-prefixed in-place hosts: Claude Code
 * (`.claude-plugin/plugin.json`), Codex (`.codex-plugin/plugin.json`) and Cursor
 * (`.cursor-plugin/plugin.json`).
 *
 * These hosts read one manifest format with a few host-specific fields. Each target builds its
 * schema as `z.object({ ...vendorManifestShape, <host-specific fields> }).strict()`, so the
 * shared fields are defined once and every intended difference between hosts is a visible
 * line in that host's schema module.
 *
 * This module lives at `targets/` (not inside a target folder), so importing it from
 * `targets/<target>/` does not break the rule that a target never imports from a sibling
 * target (§3.4).
 *
 * @see https://code.claude.com/docs/en/plugins-reference
 * @see https://developers.openai.com/codex/plugins/build
 * @see https://github.com/ai-plugin-marketplace/template/blob/main/schemas/plugin.json
 */

import { z } from 'zod';

/** A manifest component path: relative to the plugin root, so it must start with `./`. */
const relativePathSchema = z.string().regex(/^\.\//);

/** A relative path (`./…`) to a `.md` file. */
const relativeMarkdownPathSchema = z.string().regex(/^\.\/.+\.md$/);

/**
 * Author object in the plugin manifest. Strict per the canonical JSON Schema
 * (`additionalProperties: false`).
 */
const vendorManifestAuthorSchema = z
  .object({
    name: z.string(),
    email: z.string().optional(),
    url: z.string().optional(),
  })
  .strict();

/**
 * The field shape every vendor manifest accepts. Spread it into a `z.object` and add the
 * host's own fields; a host that redefines a key here overrides it, which should carry a
 * comment saying why that host differs.
 */
export const vendorManifestShape = {
  /** Reserved for future migrex adoption. Accepted but not validated (§9.4 / §12.2). */
  schemaVersion: z.string().optional(),

  /** Plugin name: lowercase, hyphens, no spaces; must start with a letter. Max 64 chars. */
  name: z
    .string()
    .regex(
      /^[a-z][a-z0-9-]*$/,
      'name must be lowercase alphanumeric with hyphens, starting with a letter',
    )
    .max(64),

  /** Semantic version string (optional). */
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+/, 'version must be a valid semver string')
    .optional(),

  /** What this plugin does. */
  description: z.string().min(1).max(1024).optional(),

  /** Plugin author information. */
  author: vendorManifestAuthorSchema.optional(),

  /** Plugin homepage URL. */
  homepage: z.string().optional(),

  /** Source repository URL or shorthand. */
  repository: z.string().optional(),

  /** SPDX license identifier. */
  license: z.string().optional(),

  /** Discovery keywords. */
  keywords: z.array(z.string()).optional(),

  /**
   * Hooks configuration: a relative path to a `.json` file (starts with `./`, ends with
   * `.json`), or an inline hooks configuration object.
   */
  hooks: z
    .union([z.string().regex(/^\.\/.*\.json$/), z.record(z.string(), z.unknown())])
    .optional(),

  /**
   * Commands: a relative path, an array of relative paths, or a record of command name →
   * command object.
   */
  commands: z
    .union([relativePathSchema, z.array(relativePathSchema), z.record(z.string(), z.unknown())])
    .optional(),

  /** Agent definitions: a relative `.md` path or an array of them. */
  agents: z.union([relativeMarkdownPathSchema, z.array(relativeMarkdownPathSchema)]).optional(),

  /**
   * Skill definitions: a relative path to a skill directory (not a `SKILL.md` file) or an
   * array of them.
   */
  skills: z.union([relativePathSchema, z.array(relativePathSchema)]).optional(),

  /**
   * MCP server configuration: a relative path to a `.json` file such as `./.mcp.json`, or an
   * inline record of server configs.
   */
  mcpServers: z
    .union([z.string().regex(/^\.\/.+\.json$/), z.record(z.string(), z.unknown())])
    .optional(),
};
