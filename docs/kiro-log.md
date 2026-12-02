# Kiro build log

How Marrow was built with Kiro, one phase at a time. Source material for `KIRO.md`.

| Phase | Issue → PR | Kiro surface | Review rounds | Notable catch |
|---|---|---|---|---|
| marrow-core spec | #1 → #2, fixes #3 → #4 | Kiro Web (issue) | 1 + fix PR | 4 design gaps fixed before any code |
| core tasks 1–9 | #5 → #6 | Kiro Web | 1 | 163 tests incl. fast-check engine properties |
| core tasks 10–14 | #7 → #8 | Kiro Web | 2 | webcam source, overlay, hello-skeleton apps |
| Steady spec | #10 → #11 | Kiro Web | 1 | sway-before-hold, deadlines when frames stop, projection plane |
| Rattle Reps spec | #9 → #12 | Kiro Web | 3 | paused playhead, latched warnings, hold clipping |
| Steady tasks 1–10 | #14 → #15 | Kiro Web | 1 + `/kiro fix` | spec findings folded into tests |
| Rattle Reps tasks 1–9 | #13 → #16 | Kiro Web | 1 (clean) | 209 tests total |
| Tooling: MCP server, power, PBT sweep | #23 → PR | Kiro MCP, power, custom agent | n/a | property-hunter sweep of all three specs found no counterexamples, a11y-reviewer found nothing to fix; 7 review findings now have property tests (see `docs/pbt-sweep.md`) |
| chore/agents-v3 | Hark | — | Root cause of "custom agents can't be launched" in PR #24: all three `.kiro/agents/*.json` used CLI 2.x fields (`allowedTools`, `toolsSettings`, `fs_read`) with no `permissions` block, which IDE 1.0 / CLI V3 / Web skip. Rewritten as V3 Markdown agents with `permissions.rules`. Retest via a Kiro Web issue. |
| fix/codex-pr28-findings | Codex review → local fix | Kiro CLI | 1 | Three review catches, each with a failing test first: (P1) webcam angles ignored the frame aspect ratio (135° read as ~150.6° at 1280x720), now `Frame.aspect` from the video size and metrics scale x and z; (P2) form-rule debounce survived NaN frames, causing false `hips-sagging`, now restarted; (P2) Steady stance timer used `hold:end.t`, so lost-pose over-counted by the gap and could report `cap`, now uses `startT + durationMs`. |
| fix/review-findings-p1-p2 | Code review → local fix | Kiro CLI | 1 | Ten review catches, each with a failing test first (property tests P19b, P25, P26, P-facing). Core: (P1) phase-scoped form rules now apply only inside the phase's retention band, so a slow stand-up no longer gets "Sink a little deeper" (and the app judges depth only by the rep minimum); (P1) `advance` and frame gaps over `holdGapMs` restart the debounce, so sway before and after a pose loss no longer joins up; (P1) phase entry shrinks only the edge facing the current phase, so a 15 fps chair stand (160 → 175) is counted; (P1) offsets take an optional `facing` pair, so lunge rules work facing either way; (P2) fixtures carry `aspect`. Specs: push-up `hips-sagging` scoped to `down` (the suggested `["up","down"]` still fired on hands and knees with straight arms, which reads as `up`). Steady: overlay takes the camera aspect and is mirrored, lost-pose timer starts after `start()` resolves, chair-stand setup says left side toward the camera. MCP `replay_fixture` smooths by default. Sub-agents: property-hunter (no failures; added 6 properties, incl. a frame-by-frame check that `entryIntervals` matches `step()`; noted that reachability ignores phases on other metrics, now stated in R5.8) and a11y-reviewer (a portrait camera pushed Stop off screen, and the canvas jumped on the first frame; both fixed with tests). |
