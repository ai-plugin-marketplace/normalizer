/**
 * The vocabulary in which a transform states how a host's form of a plugin differs from the
 * authored source.
 *
 * Transforms describe changes instead of writing files, so that the caller decides where each
 * host's form is written, and so that a build and a freshness check work from the same description.
 * The vocabulary is shared by every feature's transform; it says nothing about any one feature.
 */

/**
 * One change to a plugin's files that turns the authored source into a host's form.
 *
 * A host's changes are an ordered list, applied one after another to a copy of the authored
 * source. Every path is relative to the plugin's root, uses forward slashes, and names a location
 * in the tree as it stands when that change is applied: a `write` that follows a `move` names the
 * moved location.
 *
 * - `write`: create the file, or replace its content. Parent directories that do not exist are
 *   created. `mode`, when present, is the file's permission bits (for example `0o755` for a file
 *   that must be executable); when absent, a new file gets the default permissions and a replaced
 *   file keeps its own.
 * - `remove`: the file, or the directory and everything under it, is absent from the host's form.
 *   The path exists when the change is applied.
 * - `move`: the file or directory is relocated; what is under a moved directory moves with it. The
 *   destination never exists when the change is applied, so a move never merges or overwrites.
 *
 * While this type is beta, further kinds and further optional fields may be added. A consumer must
 * reject a change whose `kind` it does not know rather than skip it, since skipping a change would
 * produce a host form that silently differs from the one described.
 *
 * @beta
 */
export type HostFileChange =
  | {
      readonly kind: 'write';
      readonly path: string;
      readonly content: string;
      readonly mode?: number;
    }
  | { readonly kind: 'remove'; readonly path: string }
  | { readonly kind: 'move'; readonly from: string; readonly to: string };
