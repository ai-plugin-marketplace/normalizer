/**
 * The host-neutral form of standing instructions ("rules"): what an author wants an agent to know in
 * every session, or whenever it works on certain files.
 *
 * Hosts keep these in differently named files and scope them differently. A reader turns a host's
 * files into this form and a writer turns this form into a host's files, so a conversion between two
 * hosts is a read followed by a write.
 *
 * @see ../../docs/specs/unified-model.md section 11
 */
import { posix } from 'node:path';
import { z } from 'zod';

/**
 * The hosts whose instruction files can be read and written, named as build targets are.
 *
 * @beta
 */
export type RuleHost = 'claude' | 'codex';

/**
 * Whose files are converted: a project's, with paths relative to its root, or a user's own, with
 * paths relative to the host's configuration directory (`~/.claude`, `~/.codex`).
 *
 * @beta
 */
export type RuleScope = 'project' | 'user';

/**
 * One set of standing instructions, independent of any host.
 *
 * @beta
 */
export interface RuleDeclaration {
  /** The instructions, as Markdown without frontmatter. */
  readonly content: string;
  /**
   * A name for a rule that has a file of its own where the host allows that, such as `testing` or
   * `frontend/forms`. Absent for a directory's main instructions.
   */
  readonly name?: string | undefined;
  /**
   * The project directory the instructions are about, relative to the project's root. Absent means
   * the whole project.
   */
  readonly directory?: string | undefined;
  /**
   * Glob patterns, relative to `directory`, of the files the rule is for. Absent means the rule
   * always applies. A rule with patterns needs a `name`.
   */
  readonly paths?: readonly string[] | undefined;
  /** The instructions are one person's own, and must stay out of files a project shares. */
  readonly personal?: boolean | undefined;
  /**
   * Files that `content` pulls in with `@path`, in the order they are loaded. An `@path` in
   * `content` with no entry here is plain text.
   */
  readonly imports?:
    | readonly {
        /** The file, relative to the project's root or the host's configuration directory. */
        readonly path: string;
        readonly content: string;
      }[]
    | undefined;
}

/** Whether a path is relative, normalized, and stays inside the directory it is relative to. */
function isInside(path: string): boolean {
  return (
    path !== '' &&
    path !== '.' &&
    !/[\\\0]/.test(path) &&
    !posix.isAbsolute(path) &&
    !path.startsWith('..') &&
    posix.normalize(path) === path &&
    !path.endsWith('/')
  );
}

const insideSchema = z.string().refine(isInside, 'must be a relative path with no `..`');

const ruleSchema = z.strictObject({
  content: z.string().refine((text) => text.trim() !== '', 'must not be empty'),
  name: insideSchema.optional(),
  directory: insideSchema.optional(),
  paths: z.array(z.string().min(1)).min(1).optional(),
  personal: z.boolean().optional(),
  imports: z.array(z.strictObject({ path: z.string().min(1), content: z.string() })).optional(),
});

/** What is wrong with a declaration, or `undefined` when nothing is. */
export function ruleProblem(rule: RuleDeclaration, scope: RuleScope): string | undefined {
  const result = ruleSchema.safeParse(rule);
  if (!result.success) {
    return result.error.issues
      .map(({ path, message }) => (path.length > 0 ? `${path.join('.')}: ${message}` : message))
      .join('; ');
  }
  if (rule.paths !== undefined && rule.name === undefined) return '`paths` needs a `name`';
  if (rule.personal === true && (rule.name !== undefined || rule.paths !== undefined)) {
    return 'a personal rule cannot have a `name` or `paths`';
  }
  if (scope === 'user' && (rule.directory !== undefined || rule.personal !== undefined)) {
    return "`directory` and `personal` apply only to a project's rules";
  }
  return undefined;
}

/** How a rule is named in outcomes: its directory and name, or `.` for a root's main instructions. */
export function ruleSubject(rule: RuleDeclaration): string {
  const place = posix.join(rule.directory ?? '.', rule.name ?? '.').replace(/(?<=.)\/$/, '');
  return rule.personal === true ? `${place}#personal` : place;
}

/** Instructions without the blank lines around them, which carry no meaning. */
export function tidy(text: string): string {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/^(?:[ \t]*\r?\n)+/, '')
    .trimEnd();
}
