import { createFixturePlayer, type Fixture, type Frame, type PoseSource } from 'marrow-core';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OUTCOMES, type StanceOutcome } from '../clips/outcomes';
import { buildResult, type RunOutcome } from '../logic/result';
import { TEST_BY_ID } from '../tests';
import { COUNTDOWN_SECONDS, createRunController } from './controller';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const test = TEST_BY_ID['single-leg-stance-right'];
const designed = OUTCOMES['single-leg-stance-right'] as StanceOutcome;
const HOLD_GAP_MS = test.spec.holdGapMs;

type Blank = { kind: 'no-pose' | 'invisible'; from: number; to: number };

/**
 * The demo clip player, with frames in [from, to) blanked:
 * - `no-pose`: the frame is dropped and `onPoseLost(t)` is called, as the webcam source does when the
 *   model finds no person (core `createMediaPipeSource`).
 * - `invisible`: the frame arrives with every landmark at visibility 0, so every metric is NaN.
 */
function blankedSource(clip: Fixture, blank: Blank | null): PoseSource {
  const inBlank = (t: number) => blank !== null && t >= blank.from && t < blank.to;
  if (blank?.kind === 'invisible') {
    const frames = clip.frames.map((f) => (inBlank(f.t) ? { ...f, l: f.l.map(([x, y, z]) => [x, y, z, 0] as typeof f.l[number]) } : f));
    return createFixturePlayer({ ...clip, frames });
  }
  const inner = createFixturePlayer(clip);
  const frameFns = new Set<(f: Frame) => void>();
  const lostFns = new Set<(t: number) => void>();
  inner.onFrame((f) => {
    if (inBlank(f.t)) lostFns.forEach((fn) => fn(f.t));
    else frameFns.forEach((fn) => fn(f));
  });
  return {
    start: () => inner.start(),
    stop: () => inner.stop(),
    onFrame: (fn) => (frameFns.add(fn), () => frameFns.delete(fn)),
    onPoseLost: (fn) => (lostFns.add(fn), () => lostFns.delete(fn)),
    onError: (fn) => inner.onError(fn),
  };
}

/** Runs the stance test as the app does (countdown, demo clip, default smoothing) and returns the outcome. */
async function run(blank: Blank | null) {
  const outcomes: RunOutcome[] = [];
  const prompts: { text: string; at: number }[] = [];
  let startWall = 0;
  const c = createRunController({
    test,
    mode: 'demo',
    createSource: async () => {
      startWall = Date.now();
      return blankedSource(test.clip, blank);
    },
    onPrompt: (text) => prompts.push({ text, at: Date.now() - startWall }),
    onEnd: (o) => outcomes.push(o),
  });
  c.start();
  await vi.advanceTimersByTimeAsync(COUNTDOWN_SECONDS * 1000);
  for (let ms = 0; ms < 40000 && outcomes.length === 0; ms += 100) await vi.advanceTimersByTimeAsync(100);
  expect(outcomes).toHaveLength(1);
  return { outcome: outcomes[0]!, model: buildResult(outcomes[0]!), prompts };
}

/**
 * The README's Steady judge path: I understand > demo clip > Single-leg stance, right leg > Start.
 * The real demo source, the run controller and the core's default One-Euro smoothing.
 */
describe('README demo path: right-leg stance demo clip through the smoothed run controller', () => {
  it('reads 8.3 seconds and "You swayed past the limit"', async () => {
    const { outcome, model, prompts } = await run(null);
    expect(outcome.stop).toBe('sway');
    expect(model.value).toBe(8.3);
    expect(model.valueText).toBe('8.3');
    expect(model.stopText).toBe('You swayed past the limit.');
    expect(model.sourceLabel).toBe('Demo clip');
    expect(designed.seconds).toBe(8.3);
    // Prompts at clip start, at the lift (shown once the 500 ms hold is confirmed) and at the sway warning.
    expect(prompts.map((p) => p.text)).toEqual(['Lift your left foot off the floor now.', 'Keep going. Stay steady.', 'Steady yourself.']);
    expect(Math.abs(prompts[1]!.at - 1500)).toBeLessThanOrEqual(200);
    expect(Math.abs(prompts[2]!.at - designed.warningMs!)).toBeLessThanOrEqual(200);
  });
});

describe('planted landmark loss in the right-leg stance clip, smoothed', () => {
  // Gaps no longer than holdGapMs (1000 ms here) are bridged: the hold survives and the result is unchanged.
  it.each(['no-pose', 'invisible'] as const)('%s for 600 ms mid-stance: the run recovers to 8.3 s sway', async (kind) => {
    const { outcome, model, prompts } = await run({ kind, from: 4000, to: 4600 });
    expect(outcome.stop).toBe('sway');
    expect(model.value).toBe(8.3);
    expect(prompts.map((p) => p.text)).not.toContain(test.script.lost);
  });

  // A longer gap ends the hold with lost-pose (core holdGapMs); the stance timer stops at the last
  // in-pose frame (3.95 s), not when the loss is detected. No sway is reported.
  it.each(['no-pose', 'invisible'] as const)('%s for 2.5 s mid-stance: stops with lost-pose at the last in-pose frame', async (kind) => {
    const { outcome, model, prompts } = await run({ kind, from: 4000, to: 6500 });
    expect(outcome.stop).toBe('lost-pose');
    expect(model.value).toBe(2.9); // (3950 - 1000) ms, floored to 0.1 s
    expect(model.stopText).toBe('The camera lost sight of you.');
    expect(model.saveable).toBe(true);
    expect(prompts.map((p) => p.text)).not.toContain('Steady yourself.');
  });

  // Property (R8, P13b): a blank window anywhere in the stance before the sway onset never produces a
  // sway. A gap of at most holdGapMs leaves the designed result (within one frame if the gap ends in
  // the last 500 ms before the onset); a longer one stops with lost-pose at the last in-pose frame.
  it('property: for any blank window before the sway onset, the result is 8.3 s sway or lost-pose at the gap', async () => {
    const lastIn = (from: number) => from - 100; // the clip runs at 10 fps
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('no-pose' as const, 'invisible' as const),
        fc.integer({ min: 16, max: 80 }), // from 1.6 s (hold confirmed) to 8.0 s, in frames
        fc.integer({ min: 1, max: 30 }),
        async (kind, startFrame, lenFrames) => {
          const from = startFrame * 100;
          const to = Math.min(from + lenFrames * 100, designed.swayOnsetMs! - 100);
          fc.pre(to > from);
          const { outcome, model } = await run({ kind, from, to });
          // The first frame after the gap is at `to`, so the gap between valid frames is to - lastIn.
          if (to - lastIn(from) <= HOLD_GAP_MS) {
            expect(outcome.stop).toBe('sway');
            // A gap that ends just before the onset can move the warning by one frame: the smoothed
            // hip offset at 9.0 s reads 0.250 instead of 0.254 (limit 0.25), so it confirms at 9.4 s.
            if (to <= designed.swayOnsetMs! - 500) expect(model.value).toBe(8.3);
            else expect([8.3, 8.4]).toContain(model.value);
          } else {
            expect(outcome.stop).toBe('lost-pose');
            expect(model.value).toBe(Math.floor((lastIn(from) - designed.liftMs) / 100) / 10);
          }
        },
      ),
      { numRuns: 30 },
    );
  }, 60000);
});
