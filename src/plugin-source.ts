/**
 * The one way to read a plugin's files: a {@link PluginSource} opened over the plugin's directory.
 *
 * Every read through it applies the same rules, so no caller has to choose its own safety level:
 *
 * - a path is given relative to the plugin's root, and one that is absolute or steps out with `..`
 *   is refused;
 * - a path whose target resolves outside the plugin, through a link anywhere along it, is refused,
 *   and so is a link whose target does not exist, since its containment cannot be established;
 * - only a regular file is read as text, and what is opened is the resolved file itself, so a link
 *   swapped in between the check and the read is not followed.
 *
 * Text read this way travels as a {@link PluginFile}. The parsers below take only that type, so text
 * that did not come through these rules cannot reach them.
 *
 * Whether a link inside the plugin is acceptable at a given place is the caller's decision, not this
 * module's: {@link PluginSource.list} reports how each entry is reached, so a caller that must not
 * rewrite a file through a link can tell.
 *
 * This module also owns path containment for the package: {@link isContainedPackagePath},
 * {@link isSameOrWithin} and {@link hasTraversalSegment}.
 *
 * @see https://github.com/agentplugins/agent-plugins-spec/blob/v1.0.0/spec/1.0.0.md#41-general-requirements
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import type { z } from 'zod';

import { parseSkillFile } from './skills/skill-file.js';
import type { SkillFileParseResult } from './skills/skill-file.js';

declare const pluginFile: unique symbol;

/** Text that was read from inside a plugin through {@link PluginSource.read}. */
export interface PluginFile {
  readonly [pluginFile]: true;
  /** Where the file is, relative to the plugin's root, with `/` separators, as it was requested. */
  readonly path: string;
  /** The file's content, decoded as UTF-8. */
  readonly text: string;
}

/**
 * Why something at a path cannot be used. `problem` completes the sentence "`<path>` ...".
 *
 * - `outside`: the path, or a link along it, resolves outside the plugin, or is a dangling link.
 * - `not-a-file` / `not-a-directory`: something is there, but not what was asked for.
 * - `unreadable`: the file system refused the read.
 */
interface Unusable {
  readonly kind: 'unusable';
  readonly reason: 'outside' | 'not-a-file' | 'not-a-directory' | 'unreadable';
  readonly problem: string;
}

/** What {@link PluginSource.read} found at a path. */
type ReadResult =
  { readonly kind: 'absent' } | Unusable | { readonly kind: 'file'; readonly file: PluginFile };

/**
 * One entry of a directory, with any link already classified.
 *
 * `kind` is what is there once a link is followed; `missing` is a link whose target does not exist.
 * `via` says how the entry is reached: `direct` for an entry that is not a link, `link-within` for a
 * link whose target resolves inside the plugin, `link-outside` for one that resolves outside it or
 * does not resolve at all.
 */
export interface PluginEntry {
  readonly name: string;
  readonly kind: 'file' | 'directory' | 'other' | 'missing';
  readonly via: 'direct' | 'link-within' | 'link-outside';
}

/** What {@link PluginSource.list} found at a path: the directory's entries in name order. */
export type ListResult =
  | { readonly kind: 'absent' }
  | Unusable
  | { readonly kind: 'directory'; readonly entries: readonly PluginEntry[] };

/** A plugin's directory, read only through the rules this module describes. */
export interface PluginSource {
  /** The plugin's name, as findings about it report it. */
  readonly name: string;
  /** Reads the regular file at `relPath`, following links only while they stay inside the plugin. */
  read(relPath: string): ReadResult;
  /**
   * Lists the directory at `relPath` (`''` for the plugin's root), following links only while they
   * stay inside the plugin.
   */
  list(relDir: string): ListResult;
  /**
   * Where `relPath` resolves once every link is followed, relative to the plugin's root with `/`
   * separators (`''` for the root). Two paths that resolve alike are one file or directory on disk.
   * `undefined` when the path does not exist or resolves outside the plugin.
   */
  resolve(relPath: string): string | undefined;
}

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
 * Whether a manifest path contains a `..` parent-traversal SEGMENT. Splits on both `/` and `\` so
 * a Windows-style `..\` segment cannot slip past a `/`-only split, while a filename that merely
 * contains consecutive dots (e.g. `./my..config.json`) is NOT treated as traversal — `..` is only
 * dangerous as a whole path segment.
 */
export function hasTraversalSegment(p: string): boolean {
  return p.split(/[\\/]/).includes('..');
}

/**
 * Whether `inner` is `outer` itself or a path below it. Both are plugin-relative paths with `/`
 * separators, as {@link PluginSource.resolve} gives them; `''` is the plugin's root.
 */
export function isSameOrWithin(inner: string, outer: string): boolean {
  return outer === '' || inner === outer || inner.startsWith(`${outer}/`);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function unusable(reason: Unusable['reason'], problem: string): Unusable {
  return { kind: 'unusable', reason, problem };
}

const OUTSIDE = unusable('outside', 'does not resolve within the plugin');

/** Whether a file-system error means nothing is at the path. */
function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Whether `full` is a link whose target does not exist. */
function isDanglingLink(full: string): boolean {
  try {
    return fs.lstatSync(full, { throwIfNoEntry: false })?.isSymbolicLink() === true;
  } catch {
    return false;
  }
}

/**
 * Opens a plugin's directory for reading.
 *
 * @param name - The plugin's name for findings; the directory's base name when omitted.
 * @throws If `pluginDir` is not an existing directory. That is a caller error, not a property of
 *   the plugin's content.
 */
export function openPlugin(pluginDir: string, name = path.basename(pluginDir)): PluginSource {
  if (fs.statSync(pluginDir, { throwIfNoEntry: false })?.isDirectory() !== true) {
    throw new Error(`Plugin directory does not exist or is not a directory: ${pluginDir}`);
  }
  const root = fs.realpathSync.native(pluginDir);

  /** The absolute path of a plugin-relative one, or `undefined` when it is not plugin-relative. */
  const locate = (relPath: string): string | undefined => {
    if (relPath.includes('\0') || path.isAbsolute(relPath) || hasTraversalSegment(relPath)) {
      return undefined;
    }
    return path.join(pluginDir, ...relPath.split('/').filter((segment) => segment !== ''));
  };

  /** Where an absolute path resolves, when that is inside the plugin. */
  const realWithin = (full: string): string | undefined => {
    try {
      const real = fs.realpathSync.native(full);
      return isWithin(root, real) ? real : undefined;
    } catch {
      return undefined;
    }
  };

  /** Classifies one directory entry, following a link to see what it reaches. */
  const classify = (full: string, dirent: fs.Dirent): PluginEntry => {
    const { name: entryName } = dirent;
    if (!dirent.isSymbolicLink()) {
      const kind = dirent.isFile() ? 'file' : dirent.isDirectory() ? 'directory' : 'other';
      return { name: entryName, kind, via: 'direct' };
    }
    let target: fs.Stats | undefined;
    try {
      target = fs.statSync(full, { throwIfNoEntry: false });
    } catch {
      target = undefined;
    }
    if (target === undefined) return { name: entryName, kind: 'missing', via: 'link-outside' };
    const kind = target.isFile() ? 'file' : target.isDirectory() ? 'directory' : 'other';
    const via = isContainedPackagePath(pluginDir, full) ? 'link-within' : 'link-outside';
    return { name: entryName, kind, via };
  };

  return {
    name,

    read(relPath) {
      const full = locate(relPath);
      if (full === undefined) return OUTSIDE;
      let stat: fs.Stats | undefined;
      try {
        stat = fs.statSync(full, { throwIfNoEntry: false });
      } catch (error) {
        if (!isMissing(error)) {
          return unusable('unreadable', `could not be read (${describeError(error)})`);
        }
      }
      if (stat === undefined) {
        // A dangling link is there, but where it leads cannot be established.
        return isDanglingLink(full) ? OUTSIDE : { kind: 'absent' };
      }
      if (!isContainedPackagePath(pluginDir, full)) return OUTSIDE;
      if (!stat.isFile()) return unusable('not-a-file', 'is not a regular file');
      const real = realWithin(full);
      if (real === undefined) return OUTSIDE;
      let fd: number;
      try {
        // Open the resolved file without following a link there, so what is read is what was
        // checked. O_NONBLOCK keeps a FIFO swapped in meanwhile from blocking; fstat rejects it.
        // (Windows has no O_NOFOLLOW; there the undefined flag ORs to 0.)
        fd = fs.openSync(
          real,
          fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
        );
      } catch (error) {
        return unusable('unreadable', `could not be read (${describeError(error)})`);
      }
      try {
        if (!fs.fstatSync(fd).isFile()) return unusable('not-a-file', 'is not a regular file');
        const text = fs.readFileSync(fd, 'utf-8');
        return { kind: 'file', file: { path: relPath, text } as PluginFile };
      } catch (error) {
        return unusable('unreadable', `could not be read (${describeError(error)})`);
      } finally {
        fs.closeSync(fd);
      }
    },

    list(relDir) {
      const full = locate(relDir);
      if (full === undefined) return OUTSIDE;
      let entry: fs.Stats | undefined;
      try {
        entry = fs.lstatSync(full, { throwIfNoEntry: false });
      } catch (error) {
        if (isMissing(error)) return { kind: 'absent' };
        return unusable('unreadable', `could not be read (${describeError(error)})`);
      }
      if (entry === undefined) return { kind: 'absent' };
      if (!isContainedPackagePath(pluginDir, full)) return OUTSIDE;
      let dirents: fs.Dirent[];
      try {
        if (fs.statSync(full, { throwIfNoEntry: false })?.isDirectory() !== true) {
          return unusable('not-a-directory', 'is not a directory');
        }
        dirents = fs.readdirSync(full, { withFileTypes: true });
      } catch (error) {
        return unusable('unreadable', `could not be read (${describeError(error)})`);
      }
      const entries = dirents
        .map((dirent) => classify(path.join(full, dirent.name), dirent))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return { kind: 'directory', entries };
    },

    resolve(relPath) {
      const full = locate(relPath);
      const real = full === undefined ? undefined : realWithin(full);
      return real === undefined ? undefined : path.relative(root, real).split(path.sep).join('/');
    },
  };
}

/** The outcome of parsing a {@link PluginFile}: the value, or why the file does not hold one. */
export type FileParseResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

/** Parses a plugin's JSON file and checks it against `schema`. */
export function parseJsonFile<T>(file: PluginFile, schema: z.ZodType<T>): FileParseResult<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(file.text);
  } catch (error) {
    return { ok: false, problem: `is not valid JSON (${describeError(error)})` };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) =>
      issue.path.length === 0 ? issue.message : `${issue.path.join('.')}: ${issue.message}`,
    );
    return { ok: false, problem: `does not match its schema (${issues.join('; ')})` };
  }
  return { ok: true, value: parsed.data };
}

/** Splits a plugin's Markdown file into its YAML frontmatter and body; see `parseSkillFile`. */
export function parseFrontmatterFile(file: PluginFile): SkillFileParseResult {
  return parseSkillFile(file.text);
}
