---
'@ai-plugin-marketplace/normalizer': patch
---

Restructure the skill transforms internally: each skill is carried to a host through one per-host draft that the frontmatter and audience transforms edit in turn, and the drafts are rendered once. Projection results are unchanged.
