/**
 * Reading and re-rendering a `SKILL.md` file: YAML frontmatter between `---` fences, then a
 * Markdown body.
 *
 * A transform that projects a skill onto a host changes individual frontmatter keys and must leave
 * what the author stated alone. This module therefore keeps the frontmatter as a YAML document
 * rather than a plain object, so that an edit keeps every other key's value, the key order and the
 * comments, and it never touches the body. The file's byte-order mark and line endings are kept.
 *
 * Re-rendering edited frontmatter keeps its meaning, not its exact layout: indentation is
 * normalised, a folded scalar may be joined onto one line, and spacing inside flow collections and
 * before trailing comments may change. A file that needs no edit should not be re-rendered.
 *
 * It knows the file's structure only. Which keys mean what, and which host wants which key, belongs
 * to the transforms that use it.
 *
 * @see https://agentskills.io/specification (the `SKILL.md` format)
 */

import { isAlias, isCollection, isMap, isPair, isScalar, parseDocument } from 'yaml';
import type { Document, Pair } from 'yaml';

import { writeFrontmatterYaml } from './frontmatter-yaml.js';

/** The UTF-8 byte-order mark, as it appears at the start of decoded text. */
export const BOM = '﻿';

/**
 * The frontmatter fence: an opening `---` line, the YAML text (possibly empty), and a closing
 * `---` line. The body is everything after the closing fence's line break.
 */
const FRONTMATTER_RE = /^---[ \t]*(\r?\n)(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

/**
 * An opening fence that hosts will not read as one: `---` after blank lines, or `---` with no
 * closing line, in either case followed by a line that looks like a YAML key. The key is what tells
 * intended frontmatter from a Markdown thematic break at the top of a file that has none. The
 * first group holds the blank lines before the fence.
 */
const UNREADABLE_FENCE_RE =
  /^((?:[ \t]*\r?\n)*)---[ \t]*\r?\n[ \t]*["']?[A-Za-z_][\w-]*["']?[ \t]*:/;

/** A line break as the file writes it. */
type LineEnding = '\n' | '\r\n';

/**
 * A `SKILL.md` split into its editable frontmatter and its untouched body.
 *
 * `frontmatter` is `undefined` when the file does not open with a frontmatter fence; such a file
 * states nothing, and rendering it returns the original text.
 */
export interface SkillFile {
  /** The frontmatter as an editable YAML document whose content is a mapping (or empty). */
  readonly frontmatter: Document | undefined;
  /** The Markdown after the closing fence, byte for byte. */
  readonly body: string;
  /** Whether the file starts with a byte-order mark, which rendering restores. */
  readonly bom: boolean;
  /** The line ending of the opening fence, used for the fences and the frontmatter on rendering. */
  readonly eol: LineEnding;
}

/** The outcome of reading a `SKILL.md`: the parsed file, or why its frontmatter is unreadable. */
export type SkillFileParseResult =
  | { readonly ok: true; readonly file: SkillFile }
  | { readonly ok: false; readonly problem: string };

/**
 * Splits a `SKILL.md` into frontmatter and body.
 *
 * A reading that could miss what the author stated is reported as a problem rather than guessed at,
 * since a transform that acts on a partial reading could drop a restriction:
 *
 * - frontmatter that is not well-formed YAML (including a repeated key), or is not a mapping;
 * - an opening `---` that is not on the first line, or that has no closing `---` line. Hosts read
 *   such a file as having no frontmatter, which is almost never what its author meant.
 *
 * A leading byte-order mark is not part of the content and does not hide the fence.
 */
export function parseSkillFile(content: string): SkillFileParseResult {
  const bom = content.startsWith(BOM);
  const text = bom ? content.slice(BOM.length) : content;
  const match = FRONTMATTER_RE.exec(text);
  if (match === null) {
    const unreadable = UNREADABLE_FENCE_RE.exec(text);
    if (unreadable !== null) {
      return {
        ok: false,
        problem:
          unreadable[1] === ''
            ? 'the frontmatter opened by the first `---` line has no closing `---` line'
            : 'the opening `---` of the frontmatter is not on the first line',
      };
    }
    return { ok: true, file: { frontmatter: undefined, body: content, bom: false, eol: '\n' } };
  }
  // Problems are returned to the caller. The YAML library would otherwise also print a process
  // warning when plain values are read from a document with an unusual key.
  const frontmatter = parseDocument(match[2] ?? '', { logLevel: 'error' });
  const firstError = frontmatter.errors[0];
  if (firstError !== undefined) {
    return { ok: false, problem: `frontmatter is not valid YAML: ${firstError.message}` };
  }
  if (frontmatter.contents !== null && !isMap(frontmatter.contents)) {
    return { ok: false, problem: 'frontmatter is not a mapping of keys to values' };
  }
  return {
    ok: true,
    file: {
      frontmatter,
      body: text.slice(match[0].length),
      bom,
      eol: match[1] === '\r\n' ? '\r\n' : '\n',
    },
  };
}

/**
 * The frontmatter as plain values, for readers that interpret keys. Empty when the file has no
 * frontmatter or the frontmatter is empty. Editing the result does not change the file.
 */
export function frontmatterValues(file: SkillFile): Readonly<Record<string, unknown>> {
  const values: unknown = file.frontmatter?.toJS();
  return typeof values === 'object' && values !== null ? (values as Record<string, unknown>) : {};
}

/**
 * Removes a top-level key from a frontmatter document, keeping a comment written above it: the
 * comment moves to the key that follows, or to the end of the document when none does. A comment
 * on the removed key's own line goes with the key.
 */
export function removeFrontmatterKey(frontmatter: Document, key: string): void {
  const map = frontmatter.contents;
  if (!isMap(map)) return;
  removeFrontmatterPair(
    frontmatter,
    map.items.find((pair) => isScalar(pair.key) && pair.key.value === key),
  );
}

/**
 * Removes one top-level entry from a frontmatter document, whatever its key is (a key need not be
 * a plain string). A comment written above the entry is kept as {@link removeFrontmatterKey}
 * describes. An entry that is not in the document, or `undefined`, changes nothing.
 */
export function removeFrontmatterPair(frontmatter: Document, pair: Pair | undefined): void {
  const map = frontmatter.contents;
  if (!isMap(map) || pair === undefined) return;
  const index = map.items.indexOf(pair);
  const removed = map.items[index];
  if (removed === undefined) return;
  const comment = isScalar(removed.key) ? removed.key.commentBefore : undefined;
  map.items.splice(index, 1);
  if (comment === undefined || comment === null) return;

  const next = map.items[index]?.key;
  if (isScalar(next)) {
    next.commentBefore = next.commentBefore == null ? comment : `${comment}\n${next.commentBefore}`;
  } else {
    // The removed key stood above anything that trails the document.
    frontmatter.comment =
      frontmatter.comment == null ? comment : `${comment}\n${frontmatter.comment}`;
  }
}

/** A document's own comments as `#` lines, for a document that has no keys left to carry them. */
function commentLines(frontmatter: Document): string {
  return [frontmatter.commentBefore, frontmatter.comment]
    .flatMap((comment) => (comment == null ? [] : comment.split('\n')))
    .map((line) => `#${line}\n`)
    .join('');
}

/**
 * Renders the file back to text, with the byte-order mark and line ending it was read with. Long
 * scalars are never re-wrapped. Frontmatter left without keys renders as an empty fence that keeps
 * its comments.
 *
 * @throws If the frontmatter can no longer be written as YAML, for example when an edit removed
 *   the anchor an alias elsewhere in it refers to.
 */
export function renderSkillFile(file: SkillFile): string {
  const { frontmatter, body } = file;
  if (frontmatter === undefined) return body;
  const head = `---\n${frontmatterText(frontmatter)}---\n`;
  return `${file.bom ? BOM : ''}${file.eol === '\n' ? head : head.replaceAll('\n', file.eol)}${body}`;
}

/**
 * The YAML text between the fences. Frontmatter without keys is written as its comments alone.
 *
 * @throws If the frontmatter can no longer be written as YAML.
 */
function frontmatterText(frontmatter: Document): string {
  return writtenAsComments(frontmatter)
    ? commentLines(frontmatter)
    : writeFrontmatterYaml(frontmatter);
}

/** Whether the frontmatter has no keys, and is written as its comments alone, without YAML. */
function writtenAsComments(frontmatter: Document): boolean {
  return (
    frontmatter.contents === null ||
    (isMap(frontmatter.contents) && frontmatter.contents.items.length === 0)
  );
}

/** The tag of a YAML `!!set`, whose members the YAML writer writes as keys without their values. */
const SET_TAG = 'tag:yaml.org,2002:set';

/**
 * The characters the YAML writer refuses in an anchor or alias name, although its reader accepts
 * some of them (a no-break space, for example).
 */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is refused.
const UNWRITABLE_ANCHOR_RE = /[\x00-\x19\s,[\]{}]/;

function invalidAnchorName(name: string): string | undefined {
  return UNWRITABLE_ANCHOR_RE.test(name)
    ? `Anchor must not contain whitespace or control characters: ${JSON.stringify(name)}`
    : undefined;
}

/**
 * Why the frontmatter cannot be written as YAML, or `undefined` when it can, decided on the
 * document's structure so that {@link renderSkillFile} remains the only thing that writes it. The
 * problem is worded as the YAML writer words the error that rendering would throw.
 *
 * The check follows what the writer writes, in the order it writes it, in one pass:
 *
 * - frontmatter without keys is written as its comments alone, so nothing in it is checked;
 * - a node's anchor is written before its content, and the writer refuses some anchor names;
 * - an alias is written by name, after checking that name, and needs an anchor of that name
 *   written before it;
 * - the members of a `!!set` are written as keys without their values, so an anchor or alias on
 *   such a value is neither written nor checked.
 */
export function frontmatterWriteProblem(frontmatter: Document): string | undefined {
  if (writtenAsComments(frontmatter)) return undefined;
  const anchors = new Set<string>();
  const check = (node: unknown): string | undefined => {
    if (isAlias(node)) {
      return (
        invalidAnchorName(node.source) ??
        (anchors.has(node.source)
          ? undefined
          : `Unresolved alias (the anchor must be set before the alias): ${node.source}`)
      );
    }
    if (!isScalar(node) && !isCollection(node)) return undefined;
    if (node.anchor !== undefined && node.anchor !== '') {
      const problem = invalidAnchorName(node.anchor);
      if (problem !== undefined) return problem;
      anchors.add(node.anchor);
    }
    if (!isCollection(node)) return undefined;
    const writesValues = !(isMap(node) && node.tag === SET_TAG);
    for (const item of node.items) {
      const problem = isPair(item)
        ? (check(item.key) ?? (writesValues ? check(item.value) : undefined))
        : check(item);
      if (problem !== undefined) return problem;
    }
    return undefined;
  };
  return check(frontmatter.contents);
}
