/** Scaffold Kiro powers using the Agent Plugins root manifest.
 * @see https://kiro.dev/docs/powers/create/
 */
import { OPEN_PLUGINS_MANIFEST_SCHEMA } from '../agent-plugins-schemas.js';
import {
  INITIAL_PLUGIN_VERSION,
  resolveRequiredDescription,
  type ScaffoldedFile,
  type TargetScaffoldOptions,
} from '../scaffold-kit.js';

/** Produce the root manifest that identifies a Kiro power. @public */
export function scaffoldKiroFiles(
  pluginName: string,
  opts: TargetScaffoldOptions = {},
): ScaffoldedFile[] {
  const description = resolveRequiredDescription(pluginName, opts);
  const manifest = {
    $schema: OPEN_PLUGINS_MANIFEST_SCHEMA,
    name: pluginName,
    version: INITIAL_PLUGIN_VERSION,
    description,
    // Kiro requires an author and activation keywords; authors must replace this placeholder.
    author: { name: 'TODO: author name' },
    keywords: [pluginName],
  };
  return [{ path: 'plugin.json', content: `${JSON.stringify(manifest, null, 2)}\n` }];
}
