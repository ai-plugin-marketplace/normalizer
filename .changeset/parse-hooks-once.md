---
'@ai-plugin-marketplace/normalizer': patch
---

The Cursor and Gemini hook converters now read `hooks/claude.yaml` through the same shared parse as the Claude target, and the Claude hooks schema has moved to a shared module. Converter output is unchanged for every input that converted before. The Cursor converter no longer throws on a `null` matcher block, a `null` entry in a block's `hooks` list, or a non-list `hooks` value inside a block; it drops them, as it already did other content it cannot map.

The Cursor, Gemini and Kiro tool-name tables are now read from one shared table, with unchanged contents.
