---
'@ai-plugin-marketplace/normalizer': minor
---

Add the types for declaring a skill's audience and for reporting how each feature reaches each host.

A skill states who may invoke it with the `audience` key in its `SKILL.md` frontmatter: `user`, `agent`, or `both` (the default). An agent-only skill may also set `audience-fallback` to `omit` (the default) or `widen`, which chooses what is built on a host that cannot hide the skill from users. The new `SkillAudience`, `SkillAudienceFallback` and `SkillAudienceDeclaration` types describe the declaration after defaults are applied. A new `skill-audience-invalid` finding code reports an unrecognised value as an error, and an `audience-fallback` on any audience other than `agent` as a warning, since the fallback is ignored.

`FeatureOutcome` records the outcome of one feature on one targeted host: its `implementation` (`native`, `projection` or `unavailable`), its `fidelity` departures (`FIDELITY_OUTCOMES`: `stricter`, `weaker`, `late`, `widened`, `omitted`), and the findings that explain any loss.
