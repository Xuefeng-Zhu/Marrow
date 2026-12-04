# How we built Marrow with Kiro

This write-up uses only what the repo and `git log` show: commit authors and messages, `.kiro/`, [`docs/kiro-log.md`](docs/kiro-log.md) and [`docs/pbt-sweep.md`](docs/pbt-sweep.md). Anything the repo cannot prove is marked **(unverified)**. PR and issue numbers come from merge commit titles and the build log.

## At a glance

| Kiro surface | What it did here | Evidence in the repo |
| --- | --- | --- |
| Kiro Web | Wrote all three specs and every implementation phase from GitHub issues labeled `kiro`. It opened PRs #2, #4, #6, #8, #11, #12, #15, #16, #19, #20 and #24, and fixed review findings in `/kiro fix` rounds. | Those commits are authored by `kiro-agent[bot]` or "Kiro Agent". The issue → PR table is in `docs/kiro-log.md`. |
| Kiro CLI | Fixed the late review findings test-first: 3 in PR #29 and 10 in PR #30. It ran the custom agents as sub-agents in PR #30. | The #29 commit message ("Done with Kiro CLI (claude-opus-5.5), test-first, plus a property-hunter pass") and the last two rows of `docs/kiro-log.md`. |
| Specs | `.kiro/specs/{marrow-core,steady,rattle-reps}`, each with `requirements.md` (EARS), `design.md` and `tasks.md`. They define 27, 21 and 36 numbered correctness properties (84 in total). | Tasks are ticked `[x]`. Tests carry the property numbers (`P13`, `P26`, ...). |
| Steering | `product`, `structure`, `tech` and `workflow` are always on. `testing`, `accessibility` and `movement-specs` load only for matching files (`fileMatch`). | `.kiro/steering/*.md` front matter. |
| Hooks | Six IDE hooks: test on save, core stays lean, movement spec guard, accessibility check, property test for new logic, and spec tasks sync. | `.kiro/hooks/*.kiro.hook`. No run log is committed, so their effect is **(unverified)**. |
| MCP | `tools/marrow-mcp` gives Kiro three tools over the real core: `validate_movement`, `replay_fixture` and `list_movements`. | It is registered as `marrow` in `.kiro/settings/mcp.json`. 21 tests in `tools/marrow-mcp/src/*.test.ts`. |
| Power | `powers/marrow-movements` bundles the MCP server and an `author-movement` skill. | `plugin.json`, `mcp.json`, `skills/author-movement/SKILL.md`, and `tools/marrow-mcp/src/power.test.ts`. |
| Custom agents | `movement-author`, `property-hunter` and `a11y-reviewer`, each with least-privilege `permissions.rules`. | `.kiro/agents/*.md`. They ran in PR #29 and PR #30 (see "An honest note on custom agents"). |
| Workflow | The `marrow-phase` recipe: implement, then run property-hunter, a11y-reviewer and a behavioral reviewer in parallel, fix for at most 2 rounds, then open the PR. | `.kiro/workflows/marrow-phase.workflow.json`. No run of it is recorded **(unverified)**. |

## Spec-driven development: one requirement from spec to PR to property

The requirement we trace is the core's hysteresis rule. Noise must not create a rep.

1. **Requirement.** [`.kiro/specs/marrow-core/requirements.md`](.kiro/specs/marrow-core/requirements.md) R6a.2 says that while in phase P, the engine SHALL remain in P as long as the value is within P's range widened by the hysteresis on both ends. R10 turns it into a property. **P13 (sub-hysteresis noise):** starting at least `hysteresis` inside a phase, any noise of amplitude strictly less than `hysteresis` gives zero `phase` events after the first and zero `rep` events. (In this spec the numbered properties sit in `requirements.md` R10, not in `design.md`.)
2. **Spec PR.** Kiro Web wrote the spec from issue #1 as PR #2 (`13dcf44`, author `kiro-agent[bot]`). A Codex review of #2 found gaps. Issue #3 became PR #4 (`d45143a`), "Spec fixes: address Codex review on marrow-core", which among other things switched P14 to transition witnesses so that P13 and P14 bound noise in the same way. The log records "4 design gaps fixed before any code".
3. **Task.** `.kiro/specs/marrow-core/tasks.md` task 6, "Engine: phases, hysteresis and reps", lists "unit cases plus P11 to P14, P16, P17, with P13 and P14 noise bounded as in R10".
4. **Implementation PR.** Kiro Web implemented it from issue #5 as PR #6 (`1fb647d`, "Build marrow-core (spec tasks 1-9)", commit "feat: add rules engine phases, hysteresis and reps with test sequence generators"). `git log -S"P13 (sub-hysteresis noise)"` shows the property test first appeared in that PR.
5. **Property test.** `packages/marrow-core/src/engine/engine.test.ts`, `it('P13 (sub-hysteresis noise): ...')`. fast-check generates a spec, a phase, a base value at least `h` inside it, up to 60 noise samples of amplitude `0.99·h` and random frame gaps. It asserts exactly one `phase` event and no `rep`.
6. **The spec kept changing with the code.** In PR #30 a review found that a fast movement at a low frame rate could skip a narrow entry band, so a 15 fps chair stand was not counted. The fix rewrote R6a.3 so that only the edge facing the current phase is shrunk. It added **P26 (near-side entry)** and re-checked P13 on overlapping specs (`P13 (sub-hysteresis noise, entered by transition, overlapping specs)`). `git log -S` on the new R6a.3 wording points to `52cbe54` (#30).

## Test first: PR #29, the lost-pose stance timer

**Requirement.** [`.kiro/specs/steady/requirements.md`](.kiro/specs/steady/requirements.md) R8.2 and R8.3 say the single-leg stance stops at the first of foot-down, sway, `lost-pose`, the 30 s cap or Stop. The result is the time from the hold start to that stop, never more than 30 s.

**Finding.** A Codex review (PR #28) found that `apps/steady/src/logic/stance.ts` stopped the timer at `hold:end.t`. For `lost-pose`, the engine emits `hold:end` only after `holdGapMs` (1 s) without the pose, so the result over-counted by the gap. A short hold that was detected late could even be reported as `cap`, "You reached 30 seconds" (log: "P2 Steady stance timer used `hold:end.t`").

**Failing tests written first.** PR #29 changed the test helper so that `hold:end` carries a real `durationMs`, and added two unit cases and two properties in `apps/steady/src/logic/stance.test.ts`:

- `lost-pose counts up to the last in-pose frame, not the time the loss is detected`
- `a lost-pose detected after the cap but held for less than the cap is not reported as cap`
- `P13b the result seconds and reason match the first stop, with hold:end stopping at startT + durationMs`
- `P16b a hold:end stop reports the held duration (durationMs), capped, rounded down to 0.1 s`

The red run from the original session is not in the repo. We reproduced it while writing this document. We restored the pre-fix `stance.ts` (`git show f9cac7b^:apps/steady/src/logic/stance.ts`) and ran today's tests against it:

```
× stops on lost-pose
  → expected { seconds: 4.8, reason: 'lost-pose' } to deeply equal { seconds: 4.2, reason: 'lost-pose' }
× lost-pose counts up to the last in-pose frame, not the time the loss is detected
  → expected { seconds: 5.1, reason: 'lost-pose' } to deeply equal { seconds: 4, reason: 'lost-pose' }
× a lost-pose detected after the cap but held for less than the cap is not reported as cap
  → expected { seconds: 4.5, reason: 'cap' } to deeply equal { seconds: 4, reason: 'lost-pose' }
× P13b ...  Got AssertionError: expected { seconds: 0.1, reason: 'lost-pose' } to deeply equal { seconds: +0, ... }
× P16b ...  Got AssertionError: expected { seconds: 0.1, reason: 'lost-pose' } to deeply equal { seconds: +0, ... }
Tests  5 failed | 24 passed (29)
```

**Fix.** `stance.ts` now ends a `hold:end` at `startT + durationMs`, the last in-pose frame, and checks the cap against that time instead of the detection time:

```ts
const endT = e.type === 'hold:end' ? startT + e.durationMs : e.t;
```

**Pass.** All 29 stance tests pass on `f9cac7b` and on `52cbe54`. The same PR fixed the other two #28 findings test-first. One was a P1: webcam angles ignored the frame's aspect ratio, so a true 135° elbow read about 150.6° at 1280x720. The other was a P2: the form-rule debounce survived invalid frames and caused a false `hips-sagging`. The new tests for these are in `packages/marrow-core/src/engine/metrics.test.ts` (P-aspect) and `engine.test.ts` (P19b).

## Test first: PR #30, ten review findings

PR #30 (`52cbe54`) fixed ten review findings in Kiro CLI, with a failing test written first for each, according to `docs/kiro-log.md`. The commit title calls them "Opus review findings". Opus 5.5 did these fixes in Kiro CLI on the same organization account as #29 (see "IDE vs. CLI vs. Web" below).

| Finding | Regression test |
| --- | --- |
| P1: phase-scoped rules fired between phases, so a slow stand-up from a deep squat got "Sink a little deeper" | `apps/rattle-reps/src/movements/formRules.test.ts`, P25 in `engine.test.ts` |
| P1: the sway debounce joined up across a pose loss | `apps/steady/src/movements/reviewFindings.test.ts`, P19b in `engine.test.ts` |
| P1: a 15 fps chair stand (160 → 175) was not counted | `reviewFindings.test.ts`, P26 in `engine.test.ts` |
| P1: lunge offsets depended on which way the user faced | `formRules.test.ts`, P-facing in `metrics.test.ts` |
| P2: fixtures could not store the camera aspect | `packages/marrow-core/src/fixtures/schema.test.ts` |
| P2: MCP `replay_fixture` skipped the smoothing the apps use | `tools/marrow-mcp/src/tools/tools.test.ts` |
| P2: Steady's lost-pose prompt started before the camera was ready | `apps/steady/src/session/controller.test.ts` |
| P2: push-up `hips-sagging` fired on hands and knees before the first rep | `formRules.test.ts` |
| P2: the chair-stand setup did not name the side that faces the camera | `reviewFindings.test.ts` |
| Steady canvas: wrong aspect, not mirrored, jumped on the first frame, and a portrait camera pushed Stop off screen | `apps/steady/src/ui/canvasShape.test.tsx` |

We reproduced the first finding the same way. Restoring the pre-fix `engine.ts` and `depthCheck.ts` from `f9cac7b` makes 7 tests fail in `formRules.test.ts` and `depthCheck.test.ts`, starting with `squat: a deep rep with a slow 2 s stand-up gets no warning`. With today's code they pass. This fix moved Rattle Reps' shallow-depth cue to the end of each shallow rep. The README judge path reflects that.

## What property-based testing caught

- **The spec, before any code.** PR #2 defined P14 with each phase's midpoint as the test value. The Codex review of #2 showed that a midpoint can sit inside the previous phase's retention band, so the property could fail on a correct engine. PR #4 replaced midpoints with transition witnesses guaranteed by a reachability rule (R5.8), before PR #6 wrote any engine code.
- **Bugs in the new tests, not in the product.** The PR #24 sweep (`docs/pbt-sweep.md`) covered every numbered property in all three specs and found **no product counterexamples**. The two failures it hit were test mistakes. A shallow-squat generator used angles that never enter the bottom phase, and a deadline property cut frames after a run had legitimately ended.
- **A lesson from PR #29.** The old stance properties P13 to P16 all passed while the lost-pose bug was live. Their event generator hard-coded `durationMs: 0`, and their model stopped at `e.t`, the same wrong assumption as the code. A property only checks what its model believes. The finding came from code review (Codex, PR #28). The fix made the model independent (P13b, P16b), and only then did the properties have teeth.
- **New properties from review.** PR #30 added P19b, P25, P26 and P-facing, plus a frame-by-frame check that the spec validator's `entryIntervals` agrees with the engine's `step()`. property-hunter found no failures. It did note that reachability ignored phases on other metrics, which is now stated in R5.8.

## Spec-driven vs. vibe coding

We used specs for everything with rules: the engine, the timers, the summaries and the streaks. Every Kiro Web phase was one issue, one spec slice and one PR, and each task had to leave typecheck, tests and build green. The payoff showed in review. Findings could be phrased against a numbered requirement ("R8.3 says the result is hold start to stop") and fixed with a test tagged with that number. When a finding showed the spec was wrong, the spec changed in the same PR. PR #30 edits the core's `requirements.md` and the `design.md` of all three specs.

Small things went without a spec: the README, deploy config, theme tweaks and the agent-format migration (PR #25). Those were quicker as direct prompts. No property would have caught a broken link.

## An honest note on custom agents

PR #24 (`docs/pbt-sweep.md`) said the property-hunter prompt was followed "by hand, because custom agents cannot be launched as sub-agents in this environment." **That was wrong.** The real cause was the agent files. All three `.kiro/agents/*.json` used the old Kiro CLI 2.x schema (`allowedTools`, `toolsSettings`, `fs_read`) with no `permissions` block, so Kiro IDE 1.0, CLI V3 and Web skipped them (`docs/kiro-log.md`). PR #25 (`3922a96`) rewrote them as V3 Markdown agents with front matter and `permissions.rules`. After that, the agents ran: PR #29 records "a property-hunter pass", and PR #30 records property-hunter (6 properties added, no failures) and a11y-reviewer (2 findings, both fixed with tests) as sub-agents. We have not re-run a custom agent from a Kiro Web issue, which was the retest the log planned **(unverified on Web)**.

## The Devpost prompts

The Devpost page returned HTTP 403 to our fetch, so these headings follow the hackathon's public description (specs, hooks, steering, powers, MCP, Kiro agents) rather than the form's exact wording.

**Vibe coding.** We used it for small, unspecced work only (see above). The most useful prompts were narrow ones like "fix finding N; write the failing test first".

**Agent hooks.** We wrote six IDE hooks for the checks we kept repeating: run related tests on save, keep the core free of app names, validate and replay a changed movement spec, review UI edits for accessibility, demand a property test for new logic modules, and tick `tasks.md` after an agent run. These are IDE hooks, and most of our work ran in Kiro Web and Kiro CLI. The repo has no record of a hook firing, so we do not claim any catch from them **(unverified)**.

**Spec-driven development.** See the traces above: R6a.2/P13 from #1 → #2 → #4 → #6 → #30, and Steady R8 from #28 → #29.

**Steering.** The four always-on files carry the product rules (private by design, rules are data, lean core), the repo layout, the stack and the workflow. The three `fileMatch` files load only when relevant: testing rules for tests and logic, accessibility rules for `.tsx` and `.css`, and movement-spec rules for movement JSON. That keeps the context small for unrelated edits.

**MCP and powers.** `tools/marrow-mcp` exposes the core's own parser and replay, so an agent checks a movement spec with exactly the code the apps run. `powers/marrow-movements` packages that server with an authoring skill, for reuse outside this repo. The `movement-author` agent may call only those three tools and may not write to `packages/marrow-core/src`. Which sessions actually called these tools is not logged **(unverified)**.

**IDE vs. CLI vs. Web.**

- **Kiro Web** suited whole phases. An issue went in and a reviewable PR came out, and `/kiro fix` addressed review comments in place. It did the bulk of the code (most PRs from #2 to #24).
- **Kiro CLI** suited tight, local, test-first loops on review findings, with sub-agents (PRs #29 and #30). It ran Claude Opus 5.5 on an IAM Identity Center organization account (`kiro-cli whoami`: "Logged in with IAM Identity Center", profile `KiroProfile-us-east-1`), because the Builder ID free tier offered only Claude Sonnet 4.5.
- **Kiro IDE** has no recorded commit or session in the repo. The hooks are written in its format, but we cannot show them running **(unverified)**.
- **Not used, or not shown:** the `marrow-phase` workflow recipe has no recorded run, and no hook execution is logged.

## Sources

- `git log` at `42e29d8`, including commit authors (`kiro-agent[bot]`, Kiro Agent, maintainer) and messages.
- [`docs/kiro-log.md`](docs/kiro-log.md) for the issue → PR table, review rounds and catches.
- [`docs/pbt-sweep.md`](docs/pbt-sweep.md) for the property → test index.
- [`.kiro/`](.kiro) for specs, steering, hooks, agents, the workflow and MCP config.
- The test receipts: `npm test` at `42e29d8` passes 888 tests in 78 files (core 217, Rattle Reps 324, Steady 318, MCP 21, replays 8), including 121 fast-check property checks in 31 files.
