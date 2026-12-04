---
'@ai-plugin-marketplace/normalizer': patch
---

Restructure the skill transforms internally: each skill is carried to a host through one per-host draft that the frontmatter and audience transforms edit in turn, and the drafts are rendered once. Projection results are unchanged.

Scope: a skill's frontmatter is still written as YAML to check that it can be written, because only the YAML writer itself is an exact check and findings must match the previous release. It is written once per skill when the plugin is read (without the source keys), and once on a host where the frontmatter transform edits the skill's keys, unless that host leaves the skill out because of its audience and does not check the skill's hand-written invocation keys there. The text each check writes is reused for the host's `SKILL.md`. Rendering writes a `SKILL.md` again only when the audience transform gives the skill its prefixed name, or a native control the frontmatter does not already state with that value. These checks are the only writes whose text can go unused: when no host writes that frontmatter unchanged, or when the skill is left out of the host afterwards for another reason.
