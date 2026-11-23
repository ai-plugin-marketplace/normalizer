---
'@ai-plugin-marketplace/normalizer': minor
---

Add types that describe a skill's audience declaration and how each feature reaches each host.

- `SkillAudience` (`user`, `agent` or `both`), `SkillAudienceFallback` (`omit` or `widen`) and `SkillAudienceDeclaration` describe who may invoke a skill and, for an agent-only skill, what is built on a host that cannot hide it. The declaration is not yet read during builds.
- `FindingCode` gains `skill-audience-invalid`, reserved for audience declarations that cannot be used as written. No build reports it yet.
- `Implementation` (`native`, `projection` or `unavailable`) and `FidelityOutcome` with its value list `FIDELITY_OUTCOMES` (`stricter`, `weaker`, `late`, `widened`, `omitted`) name how a host delivers a feature and how the result departs from the author's intent.
- `FeatureOutcome` (beta) records one feature on one targeted host: its implementation, its fidelity list and the findings that explain any loss. An `unavailable` feature always has the fidelity list `[omitted]`, and `omitted` appears with no other implementation.
