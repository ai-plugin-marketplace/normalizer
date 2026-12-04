---
'@ai-plugin-marketplace/normalizer': patch
---

The Cursor and Gemini hook converters now read `hooks/claude.yaml` through the same schema-backed parse as the Claude target, using a lenient reading that keeps accepting what they accepted before: events and entry types Claude does not define, missing or blank commands, extra keys, empty documents and YAML keys left empty. Their output for that input is unchanged. A document whose fields have the wrong type (for example an event whose value is a string, or a numeric `matcher`) now fails with a `ZodError` instead of being converted.

The Cursor, Gemini and Kiro tool-name tables are now read from one shared table, with unchanged contents. The Gemini validator no longer throws when an agent's frontmatter is not valid YAML; like the Kiro validator, it skips that agent's tool check.
