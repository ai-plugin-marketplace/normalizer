/**
 * Writing a `SKILL.md` frontmatter document as YAML text: the one place this package hands a skill's
 * frontmatter to the YAML writer. Long scalars are never re-wrapped.
 *
 * Every call goes through `skill-file.ts`, which writes frontmatter for a host's output and, at
 * read time, to check that a skill's frontmatter can be written at all.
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
