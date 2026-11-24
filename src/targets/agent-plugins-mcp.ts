/**
 * Static MCP configuration semantics from Agent Plugins §7.2.1.
 * This module validates package paths and connection descriptions without launching servers,
 * connecting to endpoints, expanding runtime environments, or accessing client-managed data.
 * @see https://github.com/agentplugins/agent-plugins-spec/blob/v1.0.0/spec/1.0.0.md
 */
import * as fs from 'node:fs';
import { validateHeaderName, validateHeaderValue } from 'node:http';
import * as path from 'node:path';

import type { z } from 'zod';

import type { openPluginsMcpServerSchema } from './agent-plugins-schemas.js';

/** A validated transport shape; semantic checks refine the schema's JSON constraints. */
type IMcpServer = z.infer<typeof openPluginsMcpServerSchema>;

/** Whether a resolved child is the root itself or beneath it, with a path-segment boundary. */
function isWithin(root: string, child: string): boolean {
  const relative = path.relative(root, child);
  return (
    relative === '' ||
    (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
  );
}

/**
 * Resolve existing ancestors as well as the final path so a missing leaf beneath an external
 * symlink cannot evade containment. Existence is not required: start/connect failures belong to
 * the client, whereas the package validator owns static path safety (§4.1).
 */
export function isContainedPackagePath(pluginDir: string, candidate: string): boolean {
  try {
    const root = fs.realpathSync.native(pluginDir);
    // Preserve symlink/.. ordering. path.resolve and the non-native realpath implementation can
    // normalize away a traversal before the filesystem has resolved the symlink (§4.1).
    const absolute = path.isAbsolute(candidate)
      ? candidate
      : `${path.resolve(pluginDir)}${path.sep}${candidate}`;
    let ancestor = absolute;
    const suffix: string[] = [];
    while (!fs.existsSync(ancestor)) {
      // A dangling symlink is present package data whose containment cannot be established.
      if (fs.lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink()) {
        return false;
      }
      const parent = path.dirname(ancestor);
      if (parent === ancestor) {
        return false;
      }
      suffix.unshift(path.basename(ancestor));
      ancestor = parent;
    }
    return isWithin(root, path.resolve(fs.realpathSync.native(ancestor), ...suffix));
  } catch {
    return false;
  }
}

/**
 * A lower bound on a cwd suffix after a single non-recursive placeholder pass. The unknown data
 * path contributes a separator and zero guaranteed segments, never a guessed basename. Its real
 * segments and symlinks remain client-time checks. knownPrefix ends before the first unknown
 * expansion, so filesystem inspection never probes invented paths beyond that boundary.
 */
interface ICwdSuffix {
  readonly lexicalFloor: string;
  readonly knownPrefix: string | undefined;
}

/** Interpret only original placeholder tokens; replacement text is literal package-path data. */
function expandCwdSuffix(suffix: string, pluginRoot: string): ICwdSuffix {
  let lexicalFloor = '';
  let knownPrefix: string | undefined;
  let offset = 0;
  for (const match of suffix.matchAll(/\$\{PLUGIN_(?:ROOT|DATA)\}/g)) {
    lexicalFloor += suffix.slice(offset, match.index);
    if (match[0] === '${PLUGIN_ROOT}') {
      lexicalFloor += pluginRoot;
    } else {
      knownPrefix ??= lexicalFloor;
      lexicalFloor += '/';
    }
    offset = match.index + match[0].length;
  }
  lexicalFloor += suffix.slice(offset);
  return { lexicalFloor, knownPrefix };
}

/**
 * An opaque root has no parent accessible to the suffix. Reject traversal above that boundary
 * even if later text happens to spell a possible installation basename (§7.2.1 / §9.1).
 * Unknown embedded data paths add no guaranteed depth; uncertain traversals cannot be certified.
 */
function staysBelowBoundary(suffix: string): boolean {
  let depth = 0;
  for (const segment of suffix.split('/')) {
    if (segment === '..') {
      if (depth === 0) {
        return false;
      }
      depth--;
    } else if (segment !== '' && segment !== '.') {
      depth++;
    }
  }
  return true;
}

/**
 * Check the declared cwd root and statically provable containment. PLUGIN_ROOT is known and
 * filesystem-resolved. PLUGIN_DATA is client-selected; only its opaque lexical boundary and
 * known package prefixes can be checked here, without rescanning replacement text (§9.2).
 */
function validCwd(pluginDir: string, cwd: string): boolean {
  if (cwd.includes('\\') || cwd.includes('\0')) {
    return false;
  }
  const dataRooted = cwd.startsWith('${PLUGIN_DATA}');
  const suffix = dataRooted
    ? cwd.slice('${PLUGIN_DATA}'.length)
    : cwd.startsWith('${PLUGIN_ROOT}')
      ? cwd.slice('${PLUGIN_ROOT}'.length)
      : cwd.slice('./'.length);
  const root = fs.realpathSync.native(pluginDir);
  const expanded = expandCwdSuffix(suffix, root);
  if (dataRooted) {
    return staysBelowBoundary(expanded.lexicalFloor);
  }
  if (expanded.knownPrefix === undefined) {
    return isContainedPackagePath(pluginDir, `${root}/${expanded.lexicalFloor}`);
  }
  return (
    staysBelowBoundary(expanded.lexicalFloor) &&
    isContainedPackagePath(pluginDir, `${root}/${expanded.knownPrefix}`)
  );
}

/** Loopback hosts are the only endpoints allowed to use unencrypted HTTP (§7.2.1). */
function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/** Explain one semantic violation, or return undefined when the server is statically valid. */
export function mcpServerProblem(pluginDir: string, server: IMcpServer): string | undefined {
  if (server.type === 'stdio') {
    const command = server.command;
    const relative = command.startsWith('./');
    if (
      command.includes('\0') ||
      command.includes('\\') ||
      (!relative && /[\s/]|\$\{|^[A-Za-z]:/.test(command))
    ) {
      return 'command must be one bare executable name or a plugin-relative executable token';
    }
    if (relative && !isContainedPackagePath(pluginDir, command)) {
      return 'command resolves outside the plugin root';
    }
    if (server.cwd !== undefined && !validCwd(pluginDir, server.cwd)) {
      return 'cwd containment within its declared plugin or data root cannot be established';
    }
    return undefined;
  }

  let url: URL;
  try {
    url = new URL(server.url);
  } catch {
    return 'url must be an absolute HTTP or HTTPS URL';
  }
  if (
    !/^https?:\/\//i.test(server.url) ||
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username !== '' ||
    url.password !== '' ||
    /^[a-z]+:\/\/[^/?#]*@/i.test(server.url) ||
    server.url.includes('#') ||
    (url.protocol === 'http:' && !isLoopback(url.hostname))
  ) {
    return 'url must use HTTPS (or loopback HTTP), without user information or a fragment';
  }
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(server.headers ?? {})) {
    const lower = name.toLowerCase();
    if (seen.has(lower)) {
      return 'headers must not repeat a name under different casing';
    }
    seen.add(lower);
    try {
      validateHeaderName(name);
      validateHeaderValue(name, value);
    } catch {
      return 'headers must contain valid HTTP field names and values';
    }
  }
  return undefined;
}
