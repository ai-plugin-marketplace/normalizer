---
'@ai-plugin-marketplace/normalizer': patch
---

Skills are now read through a single plugin read path that refuses paths whose links lead outside the plugin, or that dangle or loop. A host manifest that is a link pointing outside the plugin is not read; it counts as naming every directory as a skills directory, so an audience stated in a misplaced `SKILL.md` is reported as `hard`. A manifest link that dangles or loops inside the plugin names no directory, like a missing manifest.
