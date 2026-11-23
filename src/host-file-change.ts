/**
 * The vocabulary in which a transform states how a host's form of a plugin differs from the
 * authored source.
 *
 * Transforms describe changes instead of writing files, so that the caller decides where each
 * host's form is written, and so that a build and a freshness check work from the same description.
 * The vocabulary is shared by every feature's transform; it says nothing about any one feature.
 */

/**
 * One change to a plugin's files that turns the authored source into a host's form. Paths are
 * relative to the plugin's root, with forward slashes.
 *
 * - `write`: create the file, or replace its content.
 * - `remove`: the file, or the directory and everything under it, is absent from the host's form.
 * - `move`: the file or directory is relocated; what is under a moved directory moves with it.
 *
 * @beta
 */
export type HostFileChange =
  | { readonly kind: 'write'; readonly path: string; readonly content: string }
  | { readonly kind: 'remove'; readonly path: string }
  | { readonly kind: 'move'; readonly from: string; readonly to: string };
