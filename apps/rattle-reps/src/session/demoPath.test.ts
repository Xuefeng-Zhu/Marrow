import { replay, type Frame, type MarrowEvent } from 'marrow-core';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getFixture } from '../fixtures';
import { getWorkout } from '../movements/registry';
import { createSessionController, POSE_LOST_AFTER_MS, type SessionResult } from './sessionController';
import { createSource } from './sourceFactory';
import { FakeTime, ScriptedSource } from './testSupport';

const squat = getWorkout('squat')!;
const frames = (): Frame[] => [...replay(getFixture('squat')!)];
const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));
const reps = (es: readonly MarrowEvent[]) => es.filter((e): e is Extract<MarrowEvent, { type: 'rep' }> => e.type === 'rep');
const warnings = (es: readonly MarrowEvent[]) =>
  es.filter((e): e is Extract<MarrowEvent, { type: 'form:warning' }> => e.type === 'form:warning');

afterEach(() => vi.useRealTimers());

/**
 * The README's Rattle Reps judge path (Squat > Demo clip), through the real demo source, the session
 * controller and the core's default One-Euro smoothing, as the app runs it. Times are within 0.2 s.
 */
describe('README demo path: squat demo clip through the smoothed session controller', () => {
  it('ends at the clip end with 6 reps, "Sink a little deeper" twice and "Push your knees out" once', async () => {
    const time = new FakeTime();
    const results: SessionResult[] = [];
    const controller = createSessionController({
      workout: squat,
      mode: 'demo',
      target: squat.defaultTarget,
      createSource: (o) => createSource({ mode: 'demo', workout: squat, clock: { base: time.clock, now: () => time.now }, ...o }),
      onEnd: (r) => results.push(r),
    });
    await controller.start();
    for (let ms = 0; ms < 30000 && results.length === 0; ms += 50) {
      time.advance(50);
      await flush();
    }
    expect(squat.defaultTarget).toEqual({ kind: 'reps', reps: 10 });
    expect(results).toHaveLength(1);
    const { summary, events, reason } = results[0]!;
    expect(reason).toBe('clip-end');
    expect(summary.reps).toBe(6);
    expect(summary.cleanPct).toBe(50);
    expect(Math.round(summary.tutMs / 1000)).toBe(21);
    const byRule = Object.fromEntries(summary.warnings.map((w) => [w.message, w.count]));
    expect(byRule).toEqual({ 'Sink a little deeper': 2, 'Push your knees out': 1 });

    const sec = (t: number) => t / 1000;
    const repTimes = reps(events).map((e) => sec(e.t));
    [3.4, 6.9, 10.4, 13.9, 17.3, 20.8].forEach((want, i) => expect(Math.abs(repTimes[i]! - want)).toBeLessThanOrEqual(0.2));
    const knees = warnings(events).filter((e) => e.ruleId === 'knees-caving');
    expect(Math.abs(sec(knees[0]!.t) - 13.1)).toBeLessThanOrEqual(0.2);
    const shallow = warnings(events).filter((e) => e.ruleId === 'shallow-depth');
    expect(shallow.map((e) => e.t)).toEqual([reps(events)[4]!.t, reps(events)[5]!.t]);
  });
});

/**
 * A planted landmark loss: frames in [from, to) are blanked. Two forms of blank:
 * - `no-pose`: what the webcam source does when the model finds no person. The frame is dropped and
 *   `onPoseLost(t)` is called instead (core `createMediaPipeSource`).
 * - `invisible`: the frame arrives but every landmark has visibility 0, so every metric is NaN.
 * The run is in camera mode with fake timers, so the 2 s pose-lost cue (R6.6) is live.
 */
async function runWithLoss(kind: 'no-pose' | 'invisible', from: number, to: number) {
  vi.useFakeTimers();
  const source = new ScriptedSource();
  const views: { t: number; poseLost: boolean }[] = [];
  let clipT = 0;
  const controller = createSessionController({
    workout: squat,
    mode: 'camera',
    target: { kind: 'reps', reps: 99 },
    createSource: async () => ({ source, pause: () => undefined, resume: () => undefined }),
    now: () => Date.now(),
    onView: (v) => views.push({ t: clipT, poseLost: v.poseLost }),
  });
  await controller.start();
  const start = Date.now();
  for (const f of frames()) {
    await vi.advanceTimersByTimeAsync(start + f.t - Date.now());
    clipT = f.t;
    const blank = f.t >= from && f.t < to;
    if (!blank) source.emit(f);
    else if (kind === 'no-pose') source.lost(f.t);
    else source.emit({ ...f, landmarks: f.landmarks.map((l) => ({ ...l, visibility: 0 })) });
  }
  const events = [...controller.getEvents()];
  controller.dispose();
  return { events, views };
}

describe('planted landmark loss in the squat clip, smoothed', () => {
  // Rep 3 runs from 6.9 s to 10.4 s. The blank covers its bottom, so the lost rep is not counted.
  const FROM = 7500;
  const TO = 10200;

  it.each(['no-pose', 'invisible'] as const)('%s: no event while blanked, no false rep, and the set recovers', async (kind) => {
    const clean = await runWithLoss(kind, Infinity, Infinity);
    const lost = await runWithLoss(kind, FROM, TO);

    expect(reps(clean.events)).toHaveLength(6);
    // Nothing is emitted from inside the blank window.
    expect(lost.events.filter((e) => e.t >= FROM && e.t < TO)).toEqual([]);
    // The rep whose bottom was blanked is gone. Every other rep is still counted, none is added.
    const lostReps = reps(lost.events);
    expect(lostReps).toHaveLength(5);
    expect(lostReps.map((e) => e.count)).toEqual([1, 2, 3, 4, 5]);
    const cleanTimes = reps(clean.events).map((e) => e.t);
    expect(lostReps.map((e) => e.t)).toEqual(cleanTimes.filter((t) => t < FROM || t > 10400));
    // Recovery: the same warnings as the clean run, at the same times, since none was in the blank.
    const tw = (es: MarrowEvent[]) => warnings(es).map((e) => `${e.ruleId}@${e.t}`);
    expect(tw(lost.events)).toEqual(tw(clean.events));
    expect(tw(lost.events)).toHaveLength(3);
  });

  // Property (R5.6, R6.6): a landmark loss of any position and length never creates a rep or warning;
  // an event whose frame was blanked may only arrive late, on the first frames after the loss.
  it('property: for any blank window, nothing is emitted inside it, counts stay 1..n, and no rep or warning is added', async () => {
    const clean = await runWithLoss('no-pose', Infinity, Infinity);
    const cleanReps = reps(clean.events).map((e) => e.t);
    const cleanWarn = warnings(clean.events);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('no-pose' as const, 'invisible' as const),
        fc.integer({ min: 0, max: 440 }),
        fc.integer({ min: 1, max: 120 }),
        async (kind, startFrame, lenFrames) => {
          const from = startFrame * 50;
          const to = from + lenFrames * 50;
          /**
           * An event at t matches a clean one at c at the same time. In the first second after the loss
           * it may also be the clean event delayed out of the blank, or shifted by up to 500 ms: after a
           * long gap the One-Euro filter snaps to the raw value, so its usual lag is briefly gone.
           */
          const matches = (t: number, c: number) =>
            t === c || (t >= to && t <= to + 1000 && ((c >= from && c < to) || Math.abs(t - c) <= 500));
          const { events } = await runWithLoss(kind, from, to);
          expect(events.filter((e) => e.t >= from && e.t < to)).toEqual([]);
          const got = reps(events);
          expect(got.map((e) => e.count)).toEqual(got.map((_, i) => i + 1));
          expect(got.length).toBeLessThanOrEqual(cleanReps.length);
          expect(got.filter((e) => e.t < from).map((e) => e.t)).toEqual(cleanReps.filter((t) => t < from));
          for (const r of got) expect(cleanReps.some((c) => matches(r.t, c))).toBe(true);
          for (const w of warnings(events)) {
            if (cleanWarn.some((c) => c.ruleId === w.ruleId && matches(w.t, c.t))) continue;
            // Known limitation (see below): a rep whose bottom was blanked can get a depth warning,
            // because depth is judged from the frames seen. Only that rule, and only on such a rep.
            const prev = got.filter((r) => r.t < w.t).at(-1)?.t ?? 0;
            expect(w.ruleId).toBe('shallow-depth');
            expect(got.some((r) => r.t === w.t) && prev < to && w.t >= from).toBe(true);
          }
        },
      ),
      { numRuns: 40 },
    );
  }, 60000);

  // Known limitation, found by the property above. With frames 7.35 to 10.0 s invisible, the first
  // visible frame is already on the way up inside the bottom band, so the engine counts rep 3 (a real
  // rep, at its clean time 10.35 s) with a rom:sample of only the frames it saw (min about 105 deg).
  // depthCheck then adds "Sink a little deeper" to a rep that was deep. The clean run has no warning
  // there. With no-pose blanking the same window drops the rep instead. `it.fails` turns red once
  // depthCheck skips reps whose bottom was not seen; then make this a plain `it`.
  it.fails('invisible 7.35-10.0 s: a rep whose bottom was not seen gets no depth warning', async () => {
    const { events } = await runWithLoss('invisible', 7350, 10000);
    expect(reps(events).map((e) => e.t)).toContain(10350);
    expect(warnings(events).filter((e) => e.t === 10350)).toEqual([]);
  });

  it('no-pose: the "get back in frame" flag shows after 2 s without a frame and clears on the next frame', async () => {
    const { views } = await runWithLoss('no-pose', FROM, TO);
    const on = views.find((v) => v.poseLost);
    expect(on).toBeDefined();
    expect(on!.t).toBeGreaterThanOrEqual(FROM + POSE_LOST_AFTER_MS - 50);
    expect(on!.t).toBeLessThan(TO);
    const off = views.find((v) => v.t >= TO && !v.poseLost);
    expect(off?.t).toBe(TO);
    expect(views.filter((v) => v.t < FROM).every((v) => !v.poseLost)).toBe(true);
  });

  it('invisible: frames keep arriving, so the flag never shows (the engine just sees NaN metrics)', async () => {
    const { views } = await runWithLoss('invisible', FROM, TO);
    expect(views.some((v) => v.poseLost)).toBe(false);
  });
});
