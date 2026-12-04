/**
 * The one way to read a plugin's files: a {@link PluginSource} opened over the plugin's directory.
 *
 * Every read through it applies the same rules, so no caller has to choose its own safety level:
 *
 * - a path is given relative to the plugin's root, and one that is absolute or steps out with `..`
 *   is refused;
 * - a path that a link anywhere along it takes outside the plugin is refused, and so is one along
 *   which a link dangles or loops;
 * - only a regular file is read as text. What is opened is the resolved file itself, and a read
 *   whose checks detect that the plugin changed meanwhile is rejected, its bytes discarded. The
 *   checks do not cover every change made during a read; see {@link openPlugin}.
 *
 * Text read this way travels as a {@link PluginFile}. The parsers below take only that type, so text
 * that did not come through these rules cannot reach them.
 *
 * Whether a link inside the plugin is acceptable at a given place is the caller's decision, not this
 * module's: {@link PluginSource.list} and {@link PluginSource.entry} report how each entry is
 * reached, so a caller that must not rewrite a file through a link can tell.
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

/**
 * Text that was read from inside a plugin through {@link PluginSource.read}.
 *
 * Only this module creates one, and the private field makes the type nominal: a structural copy,
 * such as `{ ...file, text: 'other' }`, is not a `PluginFile`.
 */
class PluginFileValue {
  readonly #path: string;
  readonly #text: string;

  constructor(relPath: string, text: string) {
    this.#path = relPath;
    this.#text = text;
  }

  /** Where the file is, relative to the plugin's root, with `/` separators, as it was requested. */
  get path(): string {
    return this.#path;
  }

  /** The file's content, decoded as UTF-8. */
  get text(): string {
    return this.#text;
  }
}

/** Text that was read from inside a plugin through {@link PluginSource.read}. */
export type PluginFile = PluginFileValue;

/**
 * Why something at a path cannot be used. `problem` completes the sentence "`<path>` ...".
 *
 * - `outside`: a link along the path points outside the plugin, or the path resolves outside it.
 * - `unresolved`: a link along the path dangles or loops inside the plugin, so it leads nowhere.
 * - `not-a-file` / `not-a-directory`: something is there, but not what was asked for.
 * - `unreadable`: the file system refused the read.
 * - `changed`: what was opened is not what was checked, because the plugin changed meanwhile.
 */
interface Unusable {
  readonly kind: 'unusable';
  readonly reason:
    'outside' | 'unresolved' | 'not-a-file' | 'not-a-directory' | 'unreadable' | 'changed';
  readonly problem: string;
}

/** What {@link PluginSource.read} found at a path. */
type ReadResult =
  { readonly kind: 'absent' } | Unusable | { readonly kind: 'file'; readonly file: PluginFile };

/**
 * One entry of a directory, with any link already classified.
 *
 * `kind` is what is there once a link is followed; `missing` is a link whose target cannot be
 * reached, because it does not exist, loops, or cannot be looked at. `via` says how the entry is
 * reached: `direct` for an entry that is not a link, `link-within` for a link whose target resolves
 * inside the plugin, `link-outside` for one that resolves outside it or does not resolve at all.
 *
 * An entry that the directory listing names but that cannot itself be looked at, for instance in a
 * directory that can be listed but not searched, is `unreadable`: `problem` holds the refusal (it
 * completes the sentence "`<path>` ...") and `listed` what the listing alone says it is, which is
 * not checked. It is kept, so that a caller can report it rather than miss it.
 */
export type PluginEntry =
  | {
      readonly name: string;
      readonly kind: 'file' | 'directory' | 'other' | 'missing';
      readonly via: 'direct' | 'link-within' | 'link-outside';
    }
  | {
      readonly name: string;
      readonly kind: 'unreadable';
      readonly listed: 'file' | 'directory' | 'link' | 'other';
      readonly problem: string;
    };

/** What {@link PluginSource.list} found at a path: the directory's entries in name order. */
type ListResult =
  | { readonly kind: 'absent' }
  | Unusable
  | { readonly kind: 'directory'; readonly entries: readonly PluginEntry[] };

/** What {@link PluginSource.entry} found at a path. */
type EntryResult =
  { readonly kind: 'absent' } | Unusable | { readonly kind: 'entry'; readonly entry: PluginEntry };

/** A plugin's directory, read only through the rules this module describes. */
export interface PluginSource {
  /** The plugin's name, as findings about it report it. */
  readonly name: string;
  /** Reads the regular file at `relPath`, following links only while they stay inside the plugin. */
  read(relPath: string): ReadResult;
  /**
   * Lists the directory at `relPath` (`''` for the plugin's root), following links only while they
   * stay inside the plugin. For discovery; to look at one known name, use {@link PluginSource.entry}.
   */
  list(relDir: string): ListResult;
  /**
   * The entry at `relPath`, classified as {@link PluginSource.list} classifies entries, without
   * following a link at `relPath` itself. Links along the way are followed while they stay inside
   * the plugin. The name is looked up as the file system looks it up, so on a case-insensitive file
   * system `skill.md` is found as `SKILL.md`.
   */
  entry(relPath: string): EntryResult;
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

const UNRESOLVED = unusable('unresolved', 'does not resolve within the plugin');

/** How many links one lookup follows before it counts as a loop, as the operating system does. */
const MAX_LINK_HOPS = 40;

const CHANGED = unusable(
  'changed',
  'changed while it was being read, so what was read cannot be shown to be inside the plugin',
);

function unreadable(error: unknown): Unusable {
  return unusable('unreadable', `could not be read (${describeError(error)})`);
}

/** Whether a file-system error means nothing is at the path. */
function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Whether two stats describe the same file-system object. */
function sameObject(a: fs.Stats, b: fs.Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

/** What a stat or a directory listing says is there, in the terms of {@link PluginEntry}. */
function kindOf(stat: fs.Stats | fs.Dirent): 'file' | 'directory' | 'other' {
  return stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : 'other';
}

/**
 * Opens a plugin's directory for reading.
 *
 * The directory is resolved once, here, by the file system, to one absolute real path, the pinned
 * root. Every lookup is made under it, and every result is checked against it: a relative
 * `pluginDir` and its absolute form read alike.
 *
 * Node offers no lookup that confines itself to a directory, so each read checks what it opened
 * against what it resolved: the opened file must be the object at the resolved path, and, after the
 * bytes are read, that path must still resolve to itself, with no link along it. A read whose
 * checks fail is reported as `changed` and its bytes are discarded. An ancestor directory swapped
 * and restored within a single read or listing can escape these checks
 * (ai-plugin-marketplace/normalizer#49).
 *
 * @param name - The plugin's name for findings; the resolved directory's base name when omitted.
 * @throws If `pluginDir` is not an existing directory, or its entries cannot be looked up. That is
 *   a caller error, not a property of the plugin's content.
 */
export function openPlugin(pluginDir: string, name?: string): PluginSource {
  // The file system, not path arithmetic, decides what `pluginDir` names: `<link>/..` is the
  // directory above the link's target, not the directory holding the link.
  let root: string;
  try {
    root = fs.realpathSync.native(pluginDir);
  } catch {
    root = '';
  }
  if (root === '' || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Plugin directory does not exist or is not a directory: ${pluginDir}`);
  }
  // A directory whose entries cannot be looked up holds nothing that can be read; that is the
  // caller's problem, as a missing directory is, and the file system's error says why.
  fs.accessSync(root, fs.constants.X_OK);

  /** The absolute path under the root of a plugin-relative one; `undefined` if it is not one. */
  const locate = (relPath: string): string | undefined => {
    // Names are split as this platform's file system splits them: a backslash is part of a name
    // on POSIX, so a directory named `drafts\..\docs` is a name, not a traversal.
    // (hasTraversalSegment is the portable rule for paths written in manifests, not for names.)
    const segments = relPath
      .split(path.sep === '\\' ? /[\\/]/ : '/')
      .filter((segment) => segment !== '' && segment !== '.');
    if (relPath.includes('\0') || path.isAbsolute(relPath) || segments.includes('..')) {
      return undefined;
    }
    return path.join(root, ...segments);
  };

  /**
   * A read failure at `real`, the checked path the I/O was done on, named by the path as the caller
   * wrote it: `full` (a path under the root that `locate` gave) within `pluginDir` as given, so a
   * diagnostic shows the plugin's own path, not where a link along it leads.
   */
  const unreadableAt = (error: unknown, real: string, full: string): Unusable => {
    const authored = path.join(pluginDir, path.relative(root, full));
    const { problem } = unreadable(error);
    return unusable('unreadable', problem.split(real).join(authored));
  };

  /**
   * Why `full` does not resolve to something inside the plugin, found by resolving it one component
   * at a time on the real file system, reading nothing but names and link targets.
   *
   * The walk keeps `current`, a real directory with no link along it, and looks each component up
   * from there as the file system would: a name, or `..`, is looked up in `current` itself, so a
   * regular file or an unsearchable directory stops the walk where it stops resolution; a link is
   * replaced by its target, which is resolved from the real directory that holds the link.
   *
   * Where the walk stops decides the answer: a lookup that fails (missing, not a directory, not
   * searchable, or a link loop) fails inside the plugin (`unresolved` when a link led there,
   * `absent` when a name the caller wrote is missing, `blocked` otherwise) or outside it
   * (`outside`). A walk that completes is `found`, or `outside` when it ends outside the plugin.
   */
  const trace = (full: string): 'outside' | 'unresolved' | 'absent' | 'blocked' | 'found' => {
    const split = (p: string): string[] =>
      p.split(path.sep).filter((segment) => segment !== '' && segment !== '.');
    const pending = split(path.relative(root, full));
    let current = root;
    let hops = 0;
    // `pending` segments beyond this many come from a link target: a gap there is a broken link.
    let restLength = pending.length;
    const stopAt = (inTarget: boolean, missing: boolean) =>
      !isWithin(root, current)
        ? 'outside'
        : inTarget
          ? 'unresolved'
          : missing
            ? 'absent'
            : 'blocked';
    while (pending.length > 0) {
      const inTarget = pending.length > restLength;
      const segment = pending.shift() ?? '';
      restLength = Math.min(restLength, pending.length);
      // Joined as text, so the file system, not path.join, interprets the lookup in `current`.
      const next = `${current}${current.endsWith(path.sep) ? '' : path.sep}${segment}`;
      let stat: fs.Stats | undefined;
      try {
        stat = fs.lstatSync(next, { throwIfNoEntry: false });
      } catch (error) {
        return stopAt(inTarget, isMissing(error));
      }
      if (stat === undefined) return stopAt(inTarget, true);
      if (segment === '..') {
        // `current` is real, so its parent is the directory `..` names.
        current = path.dirname(current);
        continue;
      }
      if (!stat.isSymbolicLink()) {
        current = path.join(current, segment);
        continue;
      }
      hops += 1;
      if (hops > MAX_LINK_HOPS) return stopAt(true, false);
      let target: string;
      try {
        target = fs.readlinkSync(next);
      } catch {
        return stopAt(true, false);
      }
      if (path.isAbsolute(target)) current = path.parse(target).root;
      pending.unshift(...split(target));
    }
    return isWithin(root, current) ? 'found' : 'outside';
  };

  /** The real path of an existing `full` inside the plugin, or why there is none. */
  const resolveExisting = (
    full: string,
  ): { readonly kind: 'found'; readonly real: string } | { readonly kind: 'absent' } | Unusable => {
    let real: string;
    try {
      real = fs.realpathSync.native(full);
    } catch (error) {
      const traced = trace(full);
      if (traced === 'outside') return OUTSIDE;
      if (traced === 'unresolved') return UNRESOLVED;
      if (traced === 'absent') return { kind: 'absent' };
      return unreadableAt(error, full, full);
    }
    return isWithin(root, real) ? { kind: 'found', real } : OUTSIDE;
  };

  /**
   * Whether `real` still resolves to itself, with no link along it, and is still `object`. This is
   * how a read shows that what it opened is what it checked.
   *
   * What `read` and `list` establish about containment:
   *
   * - Links present before the operation are followed by `realpath` and must resolve inside the
   *   root, or the path is refused as `outside`.
   * - A leaf swapped between the check and the open: on POSIX, `read` opens with `O_NOFOLLOW`, so a
   *   link put there is not followed; on every platform the opened file's dev/ino must equal those
   *   of the object checked. Windows has no `O_NOFOLLOW`, so there the dev/ino check stands alone.
   * - After the bytes are read (or the directory listed), the path must still resolve to itself and
   *   still be that object. A change found then rejects the result and discards what was read; it
   *   does not prevent the read.
   *
   * What they do not establish: an ancestor directory swapped during a single read or listing and
   * restored before the re-check can escape them. Node has no `RESOLVE_BENEATH`-style lookup that
   * confines path resolution to a directory, so this cannot be closed here.
   *
   * @see https://github.com/ai-plugin-marketplace/normalizer/issues/49
   */
  const stillAt = (real: string, object: fs.Stats): boolean => {
    try {
      return fs.realpathSync.native(real) === real && sameObject(fs.lstatSync(real), object);
    } catch {
      return false;
    }
  };

  /** Classifies the link at `full` by where it leads. */
  const classifyLink = (entryName: string, full: string): PluginEntry => {
    let real: string;
    let target: fs.Stats;
    try {
      real = fs.realpathSync.native(full);
      target = fs.statSync(real);
    } catch {
      return { name: entryName, kind: 'missing', via: 'link-outside' };
    }
    const via = isWithin(root, real) ? 'link-within' : 'link-outside';
    return { name: entryName, kind: kindOf(target), via };
  };

  return {
    name: name ?? path.basename(root),

    read(relPath) {
      const full = locate(relPath);
      if (full === undefined) return OUTSIDE;
      const at = resolveExisting(full);
      if (at.kind !== 'found') return at;
      let checked: fs.Stats;
      try {
        checked = fs.lstatSync(at.real);
      } catch (error) {
        return isMissing(error) ? CHANGED : unreadableAt(error, at.real, full);
      }
      if (!checked.isFile()) return unusable('not-a-file', 'is not a regular file');
      let fd: number;
      try {
        // The resolved path has no link along it; O_NOFOLLOW refuses one swapped in at its end,
        // and O_NONBLOCK keeps a FIFO swapped in from blocking. (Windows has no O_NOFOLLOW; there
        // the undefined flag ORs to 0, and the identity check below stands alone.)
        fd = fs.openSync(
          at.real,
          fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
        );
      } catch (error) {
        return unreadableAt(error, at.real, full);
      }
      try {
        const opened = fs.fstatSync(fd);
        if (!opened.isFile()) return unusable('not-a-file', 'is not a regular file');
        if (!sameObject(opened, checked)) return CHANGED;
        const text = fs.readFileSync(fd, 'utf-8');
        if (!stillAt(at.real, opened)) return CHANGED;
        return { kind: 'file', file: new PluginFileValue(relPath, text) };
      } catch (error) {
        return unreadableAt(error, at.real, full);
      } finally {
        fs.closeSync(fd);
      }
    },

    list(relDir) {
      const full = locate(relDir);
      if (full === undefined) return OUTSIDE;
      const at = resolveExisting(full);
      if (at.kind !== 'found') return at;
      let before: fs.Stats;
      let dirents: fs.Dirent[];
      try {
        before = fs.lstatSync(at.real);
        if (!before.isDirectory()) return unusable('not-a-directory', 'is not a directory');
        dirents = fs.readdirSync(at.real, { withFileTypes: true });
      } catch (error) {
        return unreadableAt(error, at.real, full);
      }
      if (!stillAt(at.real, before)) return CHANGED;
      const entries: PluginEntry[] = [];
      for (const dirent of dirents) {
        const child = path.join(at.real, dirent.name);
        let own: fs.Stats | undefined;
        try {
          own = fs.lstatSync(child, { throwIfNoEntry: false });
        } catch (error) {
          // Named by the listing but not looked at: kept, with what the listing says it is.
          const listed = dirent.isSymbolicLink() ? 'link' : kindOf(dirent);
          const { problem } = unreadableAt(error, child, path.join(full, dirent.name));
          entries.push({ name: dirent.name, kind: 'unreadable', listed, problem });
          continue;
        }
        // An entry removed since the listing is no longer there to classify.
        if (own === undefined) continue;
        entries.push(
          own.isSymbolicLink()
            ? classifyLink(dirent.name, child)
            : { name: dirent.name, kind: kindOf(own), via: 'direct' },
        );
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      return { kind: 'directory', entries };
    },

    entry(relPath) {
      const full = locate(relPath);
      if (full === undefined || full === root) return OUTSIDE;
      const parent = resolveExisting(path.dirname(full));
      if (parent.kind !== 'found') return parent;
      const entryName = path.basename(full);
      const at = path.join(parent.real, entryName);
      let own: fs.Stats | undefined;
      try {
        own = fs.lstatSync(at, { throwIfNoEntry: false });
      } catch (error) {
        if (isMissing(error)) return { kind: 'absent' };
        // Name the path as the caller wrote it, through any link, not where the link leads.
        return unreadableAt(error, at, full);
      }
      if (own === undefined) return { kind: 'absent' };
      const entry: PluginEntry = own.isSymbolicLink()
        ? classifyLink(entryName, at)
        : { name: entryName, kind: kindOf(own), via: 'direct' };
      return { kind: 'entry', entry };
    },

    resolve(relPath) {
      const full = locate(relPath);
      if (full === undefined) return undefined;
      const at = resolveExisting(full);
      return at.kind === 'found'
        ? path.relative(root, at.real).split(path.sep).join('/')
        : undefined;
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
