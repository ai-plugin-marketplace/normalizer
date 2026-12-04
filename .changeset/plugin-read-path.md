---
'@ai-plugin-marketplace/normalizer': patch
---

Skills are now read through a single plugin read path that keeps every read inside the plugin. A host manifest that links out of the plugin is no longer read; it counts as naming every directory as a skills directory, so an audience stated in a misplaced `SKILL.md` is reported as `hard`.
