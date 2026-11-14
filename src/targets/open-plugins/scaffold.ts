/**
 * Pure scaffold templates for the Open Plugins target's Agent Plugins 1.0.0 package layout.
 * The root manifest identifies the portable format with $schema. Component locations are fixed,
 * optional, and never declared in manifest fields (§5–§6).
 * @see https://agent-plugins.org/specification.md
 * @see https://github.com/agentplugins/agent-plugins-spec/blob/v1.0.0/spec/1.0.0.md
 */

import {
  resolveDescription,
  INITIAL_PLUGIN_VERSION,
  type ScaffoldedFile,
  type TargetScaffoldOptions,
} from '../scaffold-kit.js';

import { OPEN_PLUGINS_MANIFEST_SCHEMA } from './schemas.js';

/**
 * Produce the Open Plugins skeleton files for a plugin.
 *
 * The portable manifest lives at root `plugin.json` (§5.1).
 *
 * @param pluginName - Plugin identity; written verbatim as the manifest `name`.
 * @param opts - Optional description and add-target placeholder behaviour.
 * @returns Files contributed by this target, with paths relative to the plugin directory.
 *
 * @public
 */
export function scaffoldOpenPluginsFiles(
  pluginName: string,
  opts: TargetScaffoldOptions = {},
): ScaffoldedFile[] {
  const description = resolveDescription(pluginName, opts);
  const manifest: Record<string, unknown> = {
    $schema: OPEN_PLUGINS_MANIFEST_SCHEMA,
    name: pluginName,
    version: INITIAL_PLUGIN_VERSION,
    // `description` is optional; omit it in placeholder mode (add-target) so the skeleton stays
    // schema-valid while leaving the field for the author.
    ...(description !== '' ? { description } : {}),
  };

  return [
    {
      path: 'plugin.json',
      content: `${JSON.stringify(manifest, null, 2)}\n`,
    },
  ];
}
