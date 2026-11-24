/** Scaffold Kiro powers using the Agent Plugins root manifest.
 * @see https://kiro.dev/docs/powers/create/
 */
import { OPEN_PLUGINS_MANIFEST_SCHEMA } from '../agent-plugins-schemas.js';
import {
  INITIAL_PLUGIN_VERSION,
  resolveDescription,
  type ScaffoldedFile,
  type TargetScaffoldOptions,
} from '../scaffold-kit.js';

/** Produce the root manifest that identifies a Kiro power. @public */
export function scaffoldKiroFiles(
  pluginName: string,
  opts: TargetScaffoldOptions = {},
): ScaffoldedFile[] {
  const description = resolveDescription(pluginName, opts);
  const manifest = {
    $schema: OPEN_PLUGINS_MANIFEST_SCHEMA,
    name: pluginName,
    version: INITIAL_PLUGIN_VERSION,
    ...(description !== '' ? { description } : {}),
  };
  return [{ path: 'plugin.json', content: `${JSON.stringify(manifest, null, 2)}\n` }];
}
