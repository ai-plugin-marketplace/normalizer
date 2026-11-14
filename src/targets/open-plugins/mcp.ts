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

import type { openPluginsMcpServerSchema } from './schemas.js';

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
 * Check cwd's declared root and containment. PLUGIN_DATA has no installation path in this API;
 * lexical escapes can be rejected here, but data-directory symlinks require client-time checks.
 */
function validCwd(pluginDir: string, cwd: string): boolean {
  if (cwd.includes('\\') || cwd.includes('\0')) {
    return false;
  }
  if (cwd.startsWith('${PLUGIN_DATA}')) {
    const suffix = cwd.slice('${PLUGIN_DATA}'.length);
    // A virtual root models only the relative relationship, never an actual client data location.
    const virtualRoot = path.resolve(path.sep, 'plugin-data');
    return (
      !suffix.includes('${PLUGIN_ROOT}') &&
      !suffix.includes('${PLUGIN_DATA}') &&
      isWithin(virtualRoot, path.resolve(virtualRoot, `.${suffix}`))
    );
  }
  const expanded = cwd.replaceAll('${PLUGIN_ROOT}', path.resolve(pluginDir));
  if (expanded.includes('${PLUGIN_DATA}')) {
    return false;
  }
  return isContainedPackagePath(pluginDir, expanded);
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
      return 'cwd must remain within its declared plugin or data root';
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
