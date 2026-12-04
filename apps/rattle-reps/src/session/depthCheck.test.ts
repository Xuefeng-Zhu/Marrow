import { createEngine, type Frame, type MarrowEvent } from 'marrow-core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { getWorkout } from '../movements/registry';
import { summarize } from '../summary/summarize';
import { createDepthChecker, depthRuleFor, withDepthWarnings } from './depthCheck';

const rep = (t: number, count: number): MarrowEvent => ({ type: 'rep', t, count, durationMs: 1000, phaseEntries: {} });
const rom = (t: number, min: number): MarrowEvent => ({
  type: 'rom:sample',
  t,
  metric: 'kneeAngle',
  min,
  max: 170,
  trigger: 'rep',
});
const coreWarn = (t: number): MarrowEvent => ({
  type: 'form:warning',
  t,
  ruleId: 'shallow-depth',
  message: 'Sink a little deeper',
  value: 105,
});
const shallowWarnings = (events: readonly MarrowEvent[]) =>
  events.filter((e) => e.type === 'form:warning' && e.ruleId === 'shallow-depth');

describe('depthRuleFor', () => {
  it('exists for squat and push-up only', () => {
    expect(depthRuleFor('squat')).toMatchObject({ bound: 100 });
    expect(depthRuleFor('push-up')).toMatchObject({ bound: 90 });
    expect(depthRuleFor('lunge')).toBeNull();
    expect(depthRuleFor('plank')).toBeNull();
    expect(depthRuleFor('nope')).toBeNull();
  });
});

describe('withDepthWarnings', () => {
  it('warns for consecutive shallow reps alternating 105 and 170 degrees, at each rep (the core warning is replaced)', () => {
    const events = [coreWarn(1500), rep(2000, 1), rom(2000, 105), rep(4000, 2), rom(4000, 105)];
    const out = withDepthWarnings(events, 'squat');
    expect(shallowWarnings(out).map((e) => e.t)).toEqual([2000, 4000]);
  });

  it('drops a core shallow-depth warning in a deep rep (review finding: rules fire between phases)', () => {
    // The core rule fires whenever the angle stays above the bound in the bottom band, e.g. a slow stand-up.
    const events = [rep(2000, 1), coreWarn(3500), rep(4000, 2), rom(4000, 75)];
    expect(shallowWarnings(withDepthWarnings(events, 'squat'))).toEqual([]);
  });

  it('warns a shallow rep that follows a clean one', () => {
    const events = [rep(2000, 1), rom(2000, 90), rep(4000, 2), rom(4000, 110)];
    const out = withDepthWarnings(events, 'squat');
    expect(shallowWarnings(out)).toEqual([
      { type: 'form:warning', t: 4000, ruleId: 'shallow-depth', message: 'Sink a little deeper', value: 110 },
    ]);
    expect(out.indexOf(shallowWarnings(out)[0]!)).toBe(out.indexOf(events[3]!) + 1);
  });

  it('gives one warning, at the rep, when the core also warned in the window', () => {
    const events = [rep(2000, 1), coreWarn(2500), rep(3000, 2), rom(3000, 120)];
    expect(shallowWarnings(withDepthWarnings(events, 'squat'))).toEqual([
      { type: 'form:warning', t: 3000, ruleId: 'shallow-depth', message: 'Sink a little deeper', value: 120 },
    ]);
  });

  it('ignores depth at the bound, other metrics and other workouts', () => {
    expect(shallowWarnings(withDepthWarnings([rep(1, 1), rom(1, 100)], 'squat'))).toHaveLength(0);
    expect(withDepthWarnings([rep(1, 1), rom(1, 150)], 'lunge')).toHaveLength(2);
    const other: MarrowEvent = { ...(rom(1, 150) as Extract<MarrowEvent, { type: 'rom:sample' }>), metric: 'other' };
    expect(withDepthWarnings([rep(1, 1), other], 'squat')).toHaveLength(2);
  });

  it('the incremental checker equals the batch form', () => {
    const events = [rep(2000, 1), rom(2000, 105), rep(4000, 2), rom(4000, 105)];
    const checker = createDepthChecker('squat');
    expect(events.flatMap((e) => checker.push(e))).toEqual(withDepthWarnings(events, 'squat'));
  });

  it('property: after merging, each rep window has at most one shallow-depth warning, and one per shallow rep', () => {
    const repArb = fc.record({ min: fc.integer({ min: 60, max: 170 }), core: fc.boolean() });
    fc.assert(
      fc.property(fc.array(repArb, { maxLength: 20 }), (reps) => {
        const events: MarrowEvent[] = [];
        reps.forEach((r, i) => {
          const t = (i + 1) * 2000;
          if (r.core && r.min > 100) events.push(coreWarn(t - 500));
          events.push(rep(t, i + 1), rom(t, r.min));
        });
        const out = withDepthWarnings(events, 'squat');
        reps.forEach((r, i) => {
          const t = (i + 1) * 2000;
          const inWindow = shallowWarnings(out).filter((e) => e.t > t - 2000 && e.t <= t);
          expect(inWindow).toHaveLength(r.min > 100 ? 1 : 0);
        });
      }),
    );
  });
});

/** A frame whose only visible landmarks are the left leg, with the given knee angle. */
function kneeFrame(t: number, angle: number): Frame {
  const rad = (angle * Math.PI) / 180;
  const landmarks = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 }));
  landmarks[23] = { x: 0.5, y: 0.3, z: 0, visibility: 1 };
  landmarks[25] = { x: 0.5, y: 0.5, z: 0, visibility: 1 };
  landmarks[27] = { x: 0.5 + 0.2 * Math.sin(rad), y: 0.5 - 0.2 * Math.cos(rad), z: 0, visibility: 1 };
  return { t, landmarks };
}

describe('latched shallow-depth warning through the real core (R1.14, review finding: latched warnings)', () => {
  // The core latches `shallow-depth` until the knee angle is back under bound - hysteresis, which standing never is,
  // and it can fire on a deep rep during a slow stand-up. So the app replaces the core's warnings with one per
  // shallow rep, judged by the rep minimum.
  it('property: any mix of shallow and deep squats gets exactly one warning per shallow rep window, and only those reps are not clean', () => {
    fc.assert(
      fc.property(
        fc.array(fc.option(fc.integer({ min: 101, max: 109 }), { nil: undefined }), { minLength: 1, maxLength: 10 }),
        fc.array(fc.integer({ min: 50, max: 90 }), { minLength: 10, maxLength: 10 }),
        (shallow, deepMins) => {
          const spec = getWorkout('squat')!.spec;
          const engine = createEngine(spec);
          const raw: MarrowEvent[] = [];
          let t = 0;
          const push = (angle: number, ms: number) => {
            for (let end = t + ms; t < end; t += 50) raw.push(...engine.push(kneeFrame(t, angle)));
          };
          push(170, 800);
          shallow.forEach((s, i) => {
            push(s ?? deepMins[i]!, 900);
            push(170, 800);
          });
          const events = withDepthWarnings(raw, 'squat');
          const reps = events.filter((e) => e.type === 'rep');
          expect(reps).toHaveLength(shallow.length);
          let prev = Number.NEGATIVE_INFINITY;
          reps.forEach((r, i) => {
            const inWindow = shallowWarnings(events).filter((e) => e.t > prev && e.t <= r.t);
            expect(inWindow, `rep ${i + 1}`).toHaveLength(shallow[i] === undefined ? 0 : 1);
            prev = r.t;
          });
          const summary = summarize({ workout: { id: 'squat', kind: 'reps' }, events, startT: 0, stopT: t });
          expect(summary.cleanReps).toBe(shallow.filter((s) => s === undefined).length);
        },
      ),
      { numRuns: 60 },
    );
  });
});
