# Sources and adaptation

Original skill reviewed 2026-11-14. Creation and maintenance references rechecked for the three-tree admission profile on 2026-12-12.

- [Pstack README](https://github.com/cursor/plugins/tree/main/pstack): verification as a foundation for reliable engineering; only relevant verification practices were adapted.
- [Create verification skill](https://github.com/cursor/plugins/blob/main/pstack/skills/create-verification-skill/SKILL.md): inspect the repo; launch/doctor/drive/evidence/cleanup; seed a feature map; prove one journey and retain evidence after teardown.
- [Maintain verification skill](https://github.com/cursor/plugins/blob/main/pstack/skills/maintain-verification-skill/SKILL.md): source reconciliation plus runtime exercise; distinguish drift from product regressions; re-drive harness fixes; preserve partial evidence.
- [Feature map example](https://github.com/cursor/plugins/tree/main/pstack/skills/create-verification-skill/references/feature-map-example): four-section feature entries and explicit entry-point coverage.
- [Lauren Tan talk](https://www.youtube.com/watch?v=I_oMJk6barY): English automatic captions retrieved using the YouTube transcript provider via Firecrawl. Provider title: “SpaceX AI engineer, Lauren Tan”. Automatic transcription may misrecognize terms. Relevant discussion describes running the user's actual surface, a feature map to help agents navigate, and evaluating verification skills rather than trusting prose. No literal transcript is redistributed here.

The project skill lives under `.agents/skills`. The user-facing routes include a Solidity ABI, terminal acceptance scripts and an optional browser demonstration. Foundry simulation, mined Anvil transactions, and browser observations are recorded separately. Runtime evidence survives outside the disposable node and build directories. The maintenance pass used the current feature branch, v0.3 architecture, public specification, CI settings, script entry points and earlier Pstack recipes.
