/**
 * Reading and re-rendering a `SKILL.md` file: YAML frontmatter between `---` fences, then a
 * Markdown body.
 *
 * A transform that projects a skill onto a host changes individual frontmatter keys and must leave
 * everything else the author wrote alone. This module therefore keeps the frontmatter as a YAML
 * document rather than a plain object, so comments, key order and scalar styles survive an edit,
 * and it never touches the body.
 *
 * It knows the file's structure only. Which keys mean what, and which host wants which key, belongs
 * to the transforms that use it.
 *
 * @see https://agentskills.io/specification (the `SKILL.md` format)
 */

import { isMap, parseDocument } from 'yaml';
import type { Document } from 'yaml';

/**
 * The frontmatter fence: an opening `---` line, the YAML text (possibly empty), and a closing
 * `---` line. The body is everything after the closing fence's line break.
 */
const FRONTMATTER_RE = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

/**
 * A `SKILL.md` split into its editable frontmatter and its untouched body.
 *
 * `frontmatter` is `undefined` when the file has no frontmatter fence at all; such a file states
 * nothing, and rendering it returns the original text.
 */
export interface SkillFile {
  /** The frontmatter as an editable YAML document whose content is a mapping (or empty). */
  readonly frontmatter: Document | undefined;
  /** The Markdown after the closing fence, byte for byte. */
  readonly body: string;
}

/** The outcome of reading a `SKILL.md`: the parsed file, or why its frontmatter is unreadable. */
export type SkillFileParseResult =
  | { readonly ok: true; readonly file: SkillFile }
  | { readonly ok: false; readonly problem: string };

/**
 * Splits a `SKILL.md` into frontmatter and body.
 *
 * Frontmatter that is not well-formed YAML (including a repeated key), or whose content is not a
 * mapping, is reported as a problem rather than guessed at: a transform that cannot read what the
 * author stated must not act on a partial reading.
 */
export function parseSkillFile(content: string): SkillFileParseResult {
  const match = FRONTMATTER_RE.exec(content);
  if (match === null) {
    return { ok: true, file: { frontmatter: undefined, body: content } };
  }
  const frontmatter = parseDocument(match[1] ?? '');
  const firstError = frontmatter.errors[0];
  if (firstError !== undefined) {
    return { ok: false, problem: `frontmatter is not valid YAML: ${firstError.message}` };
  }
  if (frontmatter.contents !== null && !isMap(frontmatter.contents)) {
    return { ok: false, problem: 'frontmatter is not a mapping of keys to values' };
  }
  return { ok: true, file: { frontmatter, body: content.slice(match[0].length) } };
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
 * Renders the file back to text. Long scalars are never re-wrapped, so a key the caller did not
 * edit keeps the line structure the author gave it.
 */
export function renderSkillFile(file: SkillFile): string {
  const { frontmatter, body } = file;
  if (frontmatter === undefined) return body;
  const isEmpty =
    frontmatter.contents === null ||
    (isMap(frontmatter.contents) && frontmatter.contents.items.length === 0);
  const yamlText = isEmpty ? '' : frontmatter.toString({ lineWidth: 0 });
  return `---\n${yamlText}---\n${body}`;
}
