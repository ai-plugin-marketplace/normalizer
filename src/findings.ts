/**
 * Findings reported by host validators.
 *
 * A finding describes one way a plugin's content fails to match what a single agent host accepts:
 * a manifest that does not satisfy the host's schema, a name that disagrees between two files the
 * host reads, and so on. Findings are about a plugin's content as one host sees it. Anything that
 * depends on where the plugin sits in a repository, or on a registry listing it, is outside this
 * package and is reported by its consumers with their own codes.
 */

/**
 * Stable codes for the classes of host-level problem a validator can report.
 *
 * - `schema-invalid` — a host-native file (manifest, MCP config, frontmatter, hooks file) does not
 *   satisfy that host's schema.
 * - `name-consistency` — two places a host reads the plugin's name from disagree.
 * - `metadata-dir-isolation` — an Open Plugins component path points outside the plugin directory
 *   or into a reserved metadata directory.
 * - `open-plugins-conformance` — the plugin breaks an Open Plugins rule that the host-specific
 *   schemas do not themselves enforce (name grammar, metadata directory contents).
 *
 * Consumers that define a wider code set should keep these literals unchanged so a
 * {@link Finding} from this package is assignable to their own finding type.
 *
 * @public
 */
export type FindingCode =
  'schema-invalid' | 'name-consistency' | 'metadata-dir-isolation' | 'open-plugins-conformance';

/**
 * A single problem found while validating a plugin's content against one host.
 *
 * @public
 */
export interface Finding {
  /** `hard` findings make the content unusable on the host; `soft` findings degrade it. */
  severity: 'hard' | 'soft';
  /** The class of problem. */
  code: FindingCode;
  /** Plugin name, if the finding is scoped to a specific plugin. */
  plugin?: string;
  /** Human-readable message. */
  message: string;
  /** Optional remediation hint. */
  hint?: string;
}
