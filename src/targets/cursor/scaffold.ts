/**
 * Scaffold templates for the Cursor target.
 *
 * `scaffoldCursorFiles` is a pure function returning the skeleton files this target contributes
 * to a new plugin. Cursor has no mechanical transform in v0.1.0, but it still owns a manifest
 * (`.cursor-plugin/plugin.json`). Every manifest carries `schemaVersion: "0.1.0"` (§12.2). No
 * generated-file sentinels — these are author-authored skeleton files (§4.3).
 *
 * The manifest skeleton is shared with the other vendor-prefixed hosts through
 * `scaffoldVendorManifest` in `../scaffold-kit.ts`; per §3.4 no file in this folder imports
 * from a sibling target folder.
 *
 * @see docs/specs/architecture.md §4 (plugin source layout)
 * @see docs/specs/architecture.md §6.4 (compatibility-assist)
 * @see docs/specs/architecture.md §12.2 (schemaVersion on every manifest)
 * @see docs/specs/architecture.md §12.5 (per-target scaffold.ts)
 */

import {
  scaffoldVendorManifest,
  type ScaffoldedFile,
  type TargetScaffoldOptions,
} from '../scaffold-kit.js';

/**
 * Produce the Cursor skeleton files for a plugin.
 *
 * The minimum required artifact (`TARGET_MIN_REQUIRED.cursor`) is `.cursor-plugin/plugin.json`.
 *
 * @param pluginName - Plugin identity; written verbatim as the manifest `name`.
 * @param opts - Optional description and add-target placeholder behaviour.
 * @returns Files contributed by this target, with paths relative to the plugin directory.
 *
 * @public
 */
export function scaffoldCursorFiles(
  pluginName: string,
  opts: TargetScaffoldOptions = {},
): ScaffoldedFile[] {
  return [scaffoldVendorManifest('.cursor-plugin', pluginName, opts)];
}
