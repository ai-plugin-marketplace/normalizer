/**
 * The Codex file beside a skill that carries its invocation policy, `agents/openai.yaml`: where it
 * is, what it states about implicit invocation, and how that is turned off.
 *
 * Both the frontmatter transform (relocating `disable-model-invocation`) and the audience transform
 * (a user-only audience) write `policy.allow_implicit_invocation: false` there. This module edits
 * the file's text and keeps everything else it states; deciding when to do so belongs to them.
 *
 * @see https://learn.chatgpt.com/docs/build-skills.md#optional-metadata
 */

import { isAlias, isMap, isScalar, parseDocument } from 'yaml';

import type { HostSkillDraft } from './model.js';
import { BOM } from './skill-file.js';

/** The path, inside a skill's directory, of the Codex file that carries the invocation policy. */
export const CODEX_POLICY_FILE = 'agents/openai.yaml';

/**
 * The content of `agents/openai.yaml` with implicit invocation turned off, keeping whatever else
 * an existing file states, its line endings and its byte-order mark. Returns `undefined` when the
 * existing file already says so, and a problem when the existing file cannot be edited safely. A
 * `policy` key with no value is an empty mapping waiting to be filled.
 */
export function codexPolicyFileContent(
  existing: string | undefined,
): { readonly content: string | undefined } | { readonly problem: string } {
  const text = existing ?? '';
  const bom = text.startsWith(BOM);
  const document = parseDocument(bom ? text.slice(BOM.length) : text);
  const firstError = document.errors[0];
  if (firstError !== undefined) {
    // The library's message continues with the offending lines and a caret under the position;
    // only its first line reads as part of a sentence.
    const firstLine = (firstError.message.split('\n')[0] ?? '').replace(/:\s*$/, '');
    return { problem: `is not valid YAML: ${firstLine}` };
  }
  if (document.contents !== null && !isMap(document.contents)) {
    return { problem: 'does not hold a mapping of keys at its top level' };
  }
  const policy: unknown = document.get('policy', true);
  if (isScalar(policy) && policy.value === null) {
    document.delete('policy');
  } else if (policy !== undefined && !isMap(policy)) {
    return { problem: 'does not hold a mapping at `policy`' };
  }
  if (document.getIn(['policy', 'allow_implicit_invocation']) === false) {
    return { content: undefined };
  }
  document.setIn(['policy', 'allow_implicit_invocation'], false);
  const content = document.toString({ lineWidth: 0 });
  return {
    content:
      (bom ? BOM : '') +
      (existing?.includes('\r\n') === true ? content.replaceAll('\n', '\r\n') : content),
  };
}

/**
 * Whether an existing `agents/openai.yaml` states `policy.allow_implicit_invocation` itself, and
 * with which value. `undefined` when it does not state it, states something other than a boolean,
 * or cannot be read; {@link codexPolicyFileContent} reports what is wrong with such a file.
 */
export function statedImplicitInvocation(existing: string): boolean | undefined {
  const document = parseDocument(existing.startsWith(BOM) ? existing.slice(BOM.length) : existing);
  if (document.errors.length > 0 || !isMap(document.contents)) return undefined;
  if (!isMap(document.get('policy', true))) return undefined;
  // Codex's reader resolves an alias, so a value given through one is a statement too.
  const node: unknown = document.getIn(['policy', 'allow_implicit_invocation'], true);
  const resolved = isAlias(node) ? node.resolve(document) : node;
  const stated: unknown = isScalar(resolved) ? resolved.value : undefined;
  return typeof stated === 'boolean' ? stated : undefined;
}

/**
 * The text of `agents/openai.yaml` as the host's output holds it so far: what an earlier transform
 * wrote for it, or else the file the author wrote, if any.
 */
export function currentPolicyFileText(draft: HostSkillDraft): string | undefined {
  if (draft.policyFileContent !== undefined) return draft.policyFileContent;
  const { codexPolicyFile } = draft.source;
  return codexPolicyFile.kind === 'file' ? codexPolicyFile.content : undefined;
}
