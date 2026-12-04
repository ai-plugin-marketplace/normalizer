---
'@ai-plugin-marketplace/normalizer': patch
---

Restructure the skill transforms internally: each skill is carried to a host through one per-host draft that the frontmatter and audience transforms edit in turn, and the drafts are rendered once. Projection results are unchanged.

Scope: frontmatter that cannot be written is still detected when the plugin is read, by running the YAML writer, because only the writer itself is an exact check and findings must match the previous release. The other renders whose result was discarded are gone: the text a check writes is reused for the host's `SKILL.md` when nothing changes it afterwards.
