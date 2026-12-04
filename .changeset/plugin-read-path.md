---
'@ai-plugin-marketplace/normalizer': patch
---

Skills are now read through a single plugin read path that keeps every read inside the plugin. A host manifest that links out of the plugin is no longer read when deciding whether a misplaced `SKILL.md` is loaded by a host; it is treated as naming every directory, so an audience stated in such a file is reported as `hard`.
