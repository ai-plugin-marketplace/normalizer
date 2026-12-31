/**
 * What Claude Code does with the Markdown of an instruction file: it drops comments that stand on
 * their own, and loads the files named with `@path`.
 *
 * The rules here were observed in Claude Code 2.1.358 and go further than its documentation, which
 * says only that code is skipped.
 */
import { lexer } from 'marked';
import type { Token } from 'marked';

const COMMENT = /<!--[\s\S]*?-->/g;

function isComment(token: Token): boolean {
  return token.type === 'html' && token.raw.trimStart().startsWith('<!--');
}

/** Whether Claude Code would drop part of this text as a comment. */
export function hasBlockComment(markdown: string): boolean {
  return lexer(markdown).some((token) => isComment(token) && token.raw.includes('-->'));
}

/** The text without the comments that stand on their own. One inside a paragraph or list stays. */
export function stripBlockComments(markdown: string): string {
  if (!hasBlockComment(markdown)) return markdown;
  return lexer(markdown)
    .map((token) => {
      if (!isComment(token)) return token.raw;
      const rest = token.raw.replace(COMMENT, '');
      return rest.trim() === '' ? '' : rest;
    })
    .join('');
}

/** The text runs in which `@path` counts: not code, not HTML, and not the target of a link. */
function textRuns(tokens: readonly Token[]): string[] {
  return tokens.flatMap((token): string[] => {
    if (token.type === 'code' || token.type === 'codespan') return [];
    if (token.type === 'html') {
      return isComment(token) ? [token.raw.replace(COMMENT, '')] : [];
    }
    if (token.type === 'table') {
      const { header, rows } = token as { header: Cell[]; rows: Cell[][] };
      return [header, ...rows].flat().flatMap((cell) => textRuns(cell.tokens));
    }
    if (token.type === 'list') {
      return (token as { items: Token[] }).items.flatMap((item) => textRuns([item]));
    }
    const { tokens: children } = token as { tokens?: Token[] };
    if (children !== undefined) return textRuns(children);
    return token.type === 'text' ? [token.raw] : [];
  });
}

interface Cell {
  tokens: Token[];
}

/** The paths named with `@path`, in order, without the `@` and any `#fragment`. */
export function importReferences(markdown: string): string[] {
  const found = textRuns(lexer(markdown)).flatMap((run) =>
    [...run.matchAll(/(?:^|\s)@((?:\\ |[^\s\\])+)/g)].map((match) =>
      (match[1] ?? '')
        .replace(/#.*$/, '')
        .replace(/[,;:.!?)]+$/, '')
        .replaceAll('\\ ', ' '),
    ),
  );
  return [...new Set(found)].filter((path) => path !== '');
}

/** Whether a reference reads as a file, rather than as a person or team that is mentioned. */
export function looksLikeFile(reference: string): boolean {
  return reference.includes('/') || /\.\w+$/.test(reference);
}
