/**
 * Validate the Open Plugins target using Agent Plugins 1.0.0 loading boundaries.
 * Root manifest failures reject the plugin. Unknown metadata warns and is ignored; component
 * failures warn without making other component types unusable. This validates configuration,
 * not skill content, server startup, network connectivity, or client-owned extensions.
 * @see https://agent-plugins.org/specification.md
 * @see https://github.com/agentplugins/agent-plugins-spec/blob/v1.0.0/spec/1.0.0.md
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { Finding } from '../../findings.js';
import { isContainedPackagePath } from '../../plugin-source.js';
import { mcpServerProblem } from '../agent-plugins-mcp.js';
import {
  isJsonObject,
  openPluginsManifestSchema,
  openPluginsMcpEnvelopeSchema,
  openPluginsMcpServerSchema,
} from './schemas.js';

/** Findings retain the existing code vocabulary; severity expresses the loading boundary. */
function invalid(plugin: string, message: string, severity: Finding['severity'] = 'soft'): Finding {
  return { severity, code: 'schema-invalid', plugin, message };
}

/**
 * Check a package location before reading it. lstat distinguishes an absent location from a
 * dangling symlink; stat checks the resolved kind after package containment is established.
 */
function locationProblem(
  pluginDir: string,
  relative: string,
  kind: 'file' | 'directory',
): string | undefined {
  const full = path.join(pluginDir, relative);
  if (!isContainedPackagePath(pluginDir, full)) {
    return `${relative} does not resolve within the plugin root`;
  }
  try {
    const stat = fs.statSync(full);
    if (kind === 'file' ? !stat.isFile() : !stat.isDirectory()) {
      return `${relative} must resolve to a regular ${kind}`;
    }
  } catch {
    return `${relative} is missing or unreadable`;
  }
  return undefined;
}

/**
 * Inspect only immediate skill directories and their exact SKILL.md entry (§7.1). Containment
 * precedes inspection of each resolved path; invalid skills produce independent soft findings.
 * Skill prose and frontmatter belong to the separate Agent Skills format and are not read here.
 */
function validateSkills(pluginDir: string, pluginName: string): Finding[] {
  let names: string[];
  try {
    names = fs.readdirSync(path.join(pluginDir, 'skills')).sort();
  } catch {
    return [invalid(pluginName, 'skills directory could not be read')];
  }
  const findings: Finding[] = [];
  for (const name of names) {
    const relative = path.join('skills', name);
    const directory = path.join(pluginDir, relative);
    if (!isContainedPackagePath(pluginDir, directory)) {
      findings.push(
        invalid(pluginName, `${relative} does not resolve within the plugin root; skill ignored`),
      );
      continue;
    }
    try {
      if (!fs.statSync(directory).isDirectory()) {
        continue;
      }
      const skill = path.join(directory, 'SKILL.md');
      if (fs.lstatSync(skill, { throwIfNoEntry: false }) === undefined) {
        continue;
      }
      if (!isContainedPackagePath(pluginDir, skill)) {
        findings.push(
          invalid(
            pluginName,
            `${relative}/SKILL.md does not resolve within the plugin root; skill ignored`,
          ),
        );
        continue;
      }
      // Only a regular-file SKILL.md is discoverable. Other in-root kinds have no skill semantics.
      if (!fs.statSync(skill).isFile()) {
        continue;
      }
    } catch {
      findings.push(invalid(pluginName, `${relative} could not be inspected; skill ignored`));
    }
  }
  return findings;
}

/** Load the closed MCP envelope, then validate each server under its own failure boundary. */
function validateMcp(pluginDir: string, pluginName: string): Finding[] {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(pluginDir, 'mcp.json'), 'utf8'));
  } catch {
    return [invalid(pluginName, 'mcp.json is not valid JSON or could not be read')];
  }
  const parsed = openPluginsMcpEnvelopeSchema.safeParse(raw);
  if (!parsed.success) {
    return [invalid(pluginName, `mcp.json failed schema validation: ${parsed.error.message}`)];
  }
  const findings: Finding[] = [];
  for (const [name, value] of Object.entries(parsed.data.mcpServers)) {
    const server = openPluginsMcpServerSchema.safeParse(value);
    const problem = server.success
      ? mcpServerProblem(pluginDir, server.data)
      : server.error.message;
    if (problem !== undefined) {
      findings.push(
        invalid(pluginName, `mcp.json server ${JSON.stringify(name)} is invalid: ${problem}`),
      );
    }
  }
  return findings;
}

/**
 * Validate root plugin.json before discovering fixed skills/ and mcp.json locations.
 *
 * Component findings use soft severity because only the affected type or server is disabled
 * (§6.2 / §7.2.2). Hard findings mean the manifest prevents all component discovery (§5.2).
 * `pluginDir` is the absolute package directory; findings identify it by its basename.
 *
 * @public
 */
export function validateOpenPluginsPlugin(pluginDir: string): Finding[] {
  const pluginName = path.basename(pluginDir);
  const manifestProblem = locationProblem(pluginDir, 'plugin.json', 'file');
  if (manifestProblem !== undefined) {
    return [invalid(pluginName, manifestProblem, 'hard')];
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));
  } catch {
    return [invalid(pluginName, 'plugin.json is not valid JSON or could not be read', 'hard')];
  }
  const parsed = openPluginsManifestSchema.safeParse(raw);
  const findings: Finding[] = [];
  if (isJsonObject(raw)) {
    for (const field of Object.keys(raw)) {
      if (!Object.hasOwn(openPluginsManifestSchema.shape, field)) {
        findings.push(
          invalid(
            pluginName,
            `plugin.json: unknown top-level field ${JSON.stringify(field)} is ignored`,
          ),
        );
      }
    }
    if (Object.hasOwn(raw, 'extensions') && !isJsonObject(raw['extensions'])) {
      findings.push(invalid(pluginName, 'plugin.json: non-object extensions field is ignored'));
    }
  }
  if (!parsed.success) {
    return [
      ...findings,
      invalid(pluginName, `plugin.json failed schema validation: ${parsed.error.message}`, 'hard'),
    ];
  }

  // Fixed locations alone control discovery. Unknown manifest paths are never accessed (§6.1).
  for (const [relative, kind] of [
    ['skills', 'directory'],
    ['mcp.json', 'file'],
  ] as const) {
    try {
      if (fs.lstatSync(path.join(pluginDir, relative), { throwIfNoEntry: false }) === undefined) {
        continue;
      }
    } catch {
      findings.push(invalid(pluginName, `${relative} could not be inspected`));
      continue;
    }
    const problem = locationProblem(pluginDir, relative, kind);
    if (problem !== undefined) {
      findings.push(invalid(pluginName, problem));
    } else if (relative === 'mcp.json') {
      findings.push(...validateMcp(pluginDir, pluginName));
    } else {
      findings.push(...validateSkills(pluginDir, pluginName));
    }
  }
  return findings;
}
