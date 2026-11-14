/**
 * Scaffold expectations from the portable manifest contract.
 * @see https://agent-plugins.org/specification.md
 * @see https://github.com/agentplugins/agent-plugins-spec/blob/v1.0.0/spec/1.0.0.md
 */
import { describe, expect, it } from 'vitest';
import { scaffoldOpenPluginsFiles } from './scaffold.js';

describe('scaffoldOpenPluginsFiles', () => {
  it('writes the root manifest with canonical schema and supplied metadata', () => {
    // spec 1.0.0 §5.1–§5.4: root manifest, required schema, name and optional metadata.
    expect(scaffoldOpenPluginsFiles('my-plugin', { description: 'Does a thing' })).toEqual([
      {
        path: 'plugin.json',
        content:
          '{\n  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",\n  "name": "my-plugin",\n  "version": "0.0.1",\n  "description": "Does a thing"\n}\n',
      },
    ]);
  });
  it('omits optional description in placeholder mode', () => {
    // spec 1.0.0 §5.2–§5.4: schemaVersion is unknown; description may be omitted.
    expect(scaffoldOpenPluginsFiles('my-plugin', { placeholder: true })).toEqual([
      {
        path: 'plugin.json',
        content:
          '{\n  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",\n  "name": "my-plugin",\n  "version": "0.0.1"\n}\n',
      },
    ]);
  });
  it('supplies a default description', () => {
    // spec 1.0.0 §5.4: optional description is a string; scaffold convention supplies this text.
    expect(scaffoldOpenPluginsFiles('my-plugin')[0]?.content).toContain(
      '"description": "A plugin for my-plugin"',
    );
  });
});
