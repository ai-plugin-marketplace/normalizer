/**
 * Findings reported by host validators and by the readers of authored declarations.
 *
 * A finding describes one way a plugin's content fails to match what a single agent host accepts:
 * a manifest that does not satisfy the host's schema, a name that disagrees between two files the
 * host reads, and so on. Findings are about a plugin's content as one host sees it. Anything that
 * depends on where the plugin sits in a repository, or on a registry listing it, is outside this
 * package and is reported by its consumers with their own codes.
 *
 * Some findings concern the authored source itself rather than one host's view of it, such as a
 * skill's audience declaration that states an unrecognised value. Others report how an authored
 * feature was carried to one host, such as a skill left out of a host that cannot enforce its
 * audience. These use their own codes.
 */

/**
 * Stable codes for the classes of problem a finding can report, about a plugin's content on one host
 * or about the authored source.
 *
 * - `schema-invalid` — a host-native file (manifest, MCP config, frontmatter, hooks file) does not
 *   satisfy that host's schema. Ignored manifest fields and isolated component failures use soft
 *   severity when the host can continue loading the rest of the plugin, as does a frontmatter key
 *   the host documents as a boolean field whose value is not one of the documented boolean forms,
 *   and which is therefore kept without being carried to another host's own form.
 * - `name-consistency` — two places a host reads the plugin's name from disagree.
 * - `metadata-dir-isolation` — reserved legacy code for metadata-directory isolation. Agent Plugins 1.0.0
 *   does not define this restriction.
 * - `open-plugins-conformance` — the plugin breaks an Open Plugins rule that the host-specific
 *   schemas do not themselves enforce (name grammar).
 * - `skill-audience-invalid` — a skill's `audience` or `audience-fallback` frontmatter is not a
 *   usable declaration. The one code covers both cases: an unrecognised value is `hard`, since the
 *   intended audience is unknown; an `audience-fallback` stated for an audience other than `agent` is
 *   `soft`: the key has nothing to apply to, so the build warns and ignores it.
 * - `skill-audience-omitted` — a skill is left out of one host's output because that host cannot
 *   enforce the skill's declared audience. On a target the unified model does not cover yet, this
 *   also applies to a skill whose declaration cannot be used. Always `soft`: leaving a skill out is
 *   the safe direction, and the finding lets the author confirm the plugin still works there
 *   without it.
 * - `skill-audience-widened` — an agent-only skill is kept on one host under the `agent-only-`
 *   prefix because its author chose that fallback. Always `soft`: users can still invoke the skill
 *   there.
 * - `skill-audience-reduced` — a host's own audience control is emitted, but the capability grid
 *   records that it honours the declared audience only in part on that host. Always `soft`.
 * - `skill-audience-unenforced` — a skill restricted to the user or to the agent, or whose
 *   declaration cannot be used, is available to both on a target that installs skills from the
 *   plugin's authored source (Vercel Skills), where it cannot be left out and nothing can enforce
 *   an audience. Always `soft`.
 * - `projection-not-implemented` — the capability grid enables a projection for a feature on one
 *   host, so the unified model calls for it there, but this package does not implement it yet
 *   (today: the conditional-read projection for an agent-only skill). Always `hard`: the build fails
 *   for that host rather than fall back to a form the model does not call for.
 * - `native-form-refuted` — a host has its own form for a feature the plugin uses, but the
 *   capability grid records a failed evaluation of it, so the build does not use it by default and
 *   handles the feature as on a host without that form. The message names the grid statement,
 *   the host and each failed evaluation. Always `soft`.
 * - `skill-audience-conflict` — a host key an author wrote by hand (`disable-model-invocation`,
 *   `user-invocable`) disagrees with another statement about who may invoke the skill. Reported
 *   on the targeted host where it has an effect. Always `soft`. The cases are:
 *   the key and the declared audience together leave nobody able to invoke the skill on Claude
 *   Code; the key, carried to another host's own form, restricts the skill there to the other
 *   audience than the declared one; the key restricts the skill to the other audience than the
 *   declared one on a host that does not read it, where the declared audience is what applies; a hand-written `agents/openai.yaml` states
 *   `policy.allow_implicit_invocation: true` against a `disable-model-invocation` key, and the file
 *   is kept as the statement about Codex; and, on a target the unified model does not cover yet,
 *   a restriction that Claude Code applies through the key is absent.
 * - `skill-name-duplicate` — two or more skills of one plugin state the same name. Always `hard`:
 *   hosts load one of them, and reports about them could not be told apart.
 * - `skill-location-unsupported` — a `SKILL.md` outside `skills/<name>/` states an audience. Only
 *   that layout is projected, so the audience would be neither enforced nor removed. `hard` where
 *   a host loads the file as a skill (the plugin's root, deeper under `skills/`, a directory a host
 *   manifest's `skills` field names); `soft` elsewhere, where no host could relax the restriction.
 * - `source-unreadable` — a file or directory of the authored source cannot be read or rewritten
 *   safely by a build: it is unreadable, is a link out of the plugin or a dangling link, is not a
 *   regular file where one is required, cannot be rewritten without losing meaning, or is one of
 *   two skill entries that are the same directory. It says nothing about whether a host would
 *   accept the content. `hard` when a skill is affected; `soft` for a directory that could only
 *   not be searched.
 * - `skill-audience-prefix-invalid` — the `agent-only-` prefix fallback cannot be built for one
 *   host: the prefixed name is not a valid skill name, is longer than 64 characters, or is already
 *   the name of something else under that host's `skills/`. Always `hard`: the build fails for that host.
 * - `skill-frontmatter-removed` — a frontmatter key an author wrote is taken out of one host's
 *   `SKILL.md`, because that host does not accept it. `soft` for a key that only configures the
 *   skill, which includes `allowed-tools`: it pre-approves tools, so without it the skill only
 *   asks for permission more often. `hard` for a key that restricts the skill (`disallowed-tools`, `paths`,
 *   `disable-model-invocation`, `user-invocable`): taking it out would lift the restriction on
 *   that host, which the author has not chosen, so the skill is left out of that host and the build
 *   fails for it.
 * - `skill-frontmatter-unenforced` — a frontmatter key that restricts a skill (`disallowed-tools`,
 *   `paths`, `disable-model-invocation`, `user-invocable`) is kept on one host that does not read
 *   it, so the restriction does not apply there. Reported per skill, key and host. Always `soft`.
 * - `skill-frontmatter-unrecorded` — a frontmatter key is kept as written on one host, although
 *   what that host does with a key it is not known to read is not established. Reported once per
 *   key and host. Always `soft`.
 *
 * - `hook-declaration-invalid` and `hook-source-conflict` are hard source or host errors;
 *   `hook-legacy-source` warns when the older source is used.
 * - `hook-power-unavailable` is a hard safety error. `hook-fallback-applied`, `hook-omitted` and
 *   `hook-fallback-unused` explain a chosen, defaulted or unnecessary fallback.
 * - `hook-failure-policy-required` is hard; `hook-failure-policy-unused` and
 *   `hook-failure-unguarded` warn about an ignored policy or a permitted failure.
 * - `hook-host-version-required` warns that an emitted safety setting needs a minimum version.
 * - `hook-rewrite-block` warns about a handler judging intermediate input, and
 *   `hook-context-limit` is hard when static context exceeds a limit. The first slice rejects
 *   rewrites and has no static context, so neither can arise from its declarations.
 * - `hook-context-truncation-risk` warns when handlers share a documented context limit.
 *
 * Consumers that define a wider code set should keep these literals unchanged so a
 * {@link Finding} from this package is assignable to their own finding type.
 *
 * @public
 */
export type FindingCode =
  | 'hook-power-unavailable'
  | 'hook-fallback-applied'
  | 'hook-omitted'
  | 'hook-failure-policy-required'
  | 'hook-failure-policy-unused'
  | 'hook-failure-unguarded'
  | 'hook-host-version-required'
  | 'hook-rewrite-block'
  | 'hook-context-truncation-risk'
  | 'hook-context-limit'
  | 'hook-fallback-unused'
  | 'hook-declaration-invalid'
  | 'hook-source-conflict'
  | 'hook-legacy-source'
  | 'schema-invalid'
  | 'name-consistency'
  | 'metadata-dir-isolation'
  | 'open-plugins-conformance'
  | 'skill-audience-invalid'
  | 'skill-audience-omitted'
  | 'skill-audience-widened'
  | 'skill-audience-reduced'
  | 'skill-audience-unenforced'
  | 'skill-audience-conflict'
  | 'skill-name-duplicate'
  | 'skill-location-unsupported'
  | 'source-unreadable'
  | 'skill-audience-prefix-invalid'
  | 'native-form-refuted'
  | 'projection-not-implemented'
  | 'skill-frontmatter-removed'
  | 'skill-frontmatter-unenforced'
  | 'skill-frontmatter-unrecorded';

/**
 * A single problem found in a plugin's content: either as one host sees it, or in what the author
 * declared in the source, independent of any host.
 *
 * @public
 */
export interface Finding {
  /**
   * `hard` findings make the content unusable: on the host, or, for a finding about the authored
   * source, wherever the affected declaration applies. `soft` findings degrade it, for example by
   * ignoring a key.
   */
  severity: 'hard' | 'soft';
  /** The class of problem. */
  code: FindingCode;
  /** Plugin name, if the finding is scoped to a specific plugin. */
  plugin?: string;
  /** Human-readable message. */
  message: string;
  /** Optional remediation hint. */
  hint?: string;
}
