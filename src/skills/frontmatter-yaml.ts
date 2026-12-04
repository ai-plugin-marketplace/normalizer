/**
 * Writing a `SKILL.md` frontmatter document as YAML text: the one place this package hands a skill's
 * frontmatter to the YAML writer. Long scalars are never re-wrapped.
 *
 * Writing is reserved for the file a host's output holds. Whether a document can be written is
 * decided on its structure (see `frontmatterWriteProblem` in `skill-file.ts`), not by writing it.
 */

import type { Document } from 'yaml';

/**
 * The frontmatter as YAML text, without the fences.
 *
 * @throws If the document cannot be written as YAML.
 */
export function writeFrontmatterYaml(frontmatter: Document): string {
  return frontmatter.toString({ lineWidth: 0 });
}
