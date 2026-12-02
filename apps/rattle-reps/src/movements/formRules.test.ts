// @vitest-environment node
/**
 * Regression tests for review findings on the form rules of the Rattle Reps specs:
 * - rules tied to a phase fired on correct reps during the move between phases,
 * - push-up `hips-sagging` fired while getting into position,
 * - lunge offsets assumed the person faces +x in the raw (unmirrored) camera image.
 */
import { createEngine, replay, type Frame, type Landmark, type MarrowEvent } from 'marrow-core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { lungeFrame } from '../../scripts/make-fixtures';
import { getFixture } from '../fixtures';
import { withDepthWarnings } from '../session/depthCheck';
import { getWorkout } from './registry';

const DT = 50;
const DEG = Math.PI / 180;

/** Landmarks with only the given points visible. */
function pose(points: Record<number, [number, number]>): Landmark[] {
  const out = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 }));
  for (const [i, [x, y]] of Object.entries(points)) out[Number(i)] = { x, y, z: 0, visibility: 1 };
  return out;
}

/** Point `len` from `at` such that the angle at `at` from straight up is `deg`. */
const ray = (at: [number, number], len: number, deg: number): [number, number] => [
  at[0] + len * Math.sin(deg * DEG),
  at[1] - len * Math.cos(deg * DEG),
];

/** Linear ramp of a value from `a` to `b` over `ms`, one sample per frame (excluding the start). */
function ramp(a: number, b: number, ms: number): number[] {
  const n = Math.max(1, Math.round(ms / DT));
  return Array.from({ length: n }, (_, i) => a + ((b - a) * (i + 1)) / n);
}
const hold = (v: number, ms: number): number[] => Array.from({ length: Math.round(ms / DT) }, () => v);

function run(id: string, frames: Frame[]): MarrowEvent[] {
  const engine = createEngine(getWorkout(id)!.spec);
  return withDepthWarnings(
    frames.flatMap((f) => engine.push(f)),
    id,
  );
}
const warnings = (ev: MarrowEvent[]) => ev.filter((e) => e.type === 'form:warning').map((e) => (e as { ruleId: string }).ruleId);
const reps = (ev: MarrowEvent[]) => ev.filter((e) => e.type === 'rep').length;
const frames = (values: number[], make: (v: number, t: number) => Landmark[]): Frame[] =>
  values.map((v, i) => ({ t: i * DT, landmarks: make(v, i * DT) }));

/** Left leg only, knee angle in degrees (as in the squat spec). */
const legPose = (knee: number) =>
  pose({ 23: [0.5, 0.3], 25: [0.5, 0.5], 27: ray([0.5, 0.5], 0.2, knee) });

/** Side-on push-up: elbow angle and shoulder-hip-ankle body line in degrees. */
function pushUpPose(elbow: number, body: number): Landmark[] {
  const shoulder: [number, number] = [0.6, 0.5];
  const elbowPt: [number, number] = [0.6, 0.65];
  const wrist: [number, number] = [elbowPt[0] + 0.15 * Math.sin((180 - elbow) * DEG), elbowPt[1] + 0.15 * Math.cos((180 - elbow) * DEG)];
  const hip: [number, number] = [0.3, 0.5];
  // The angle at the hip between the ray to the shoulder (+x) and the ray to the ankle.
  const ankle: [number, number] = [hip[0] + 0.3 * Math.cos(body * DEG), hip[1] + 0.3 * Math.sin(body * DEG)];
  return pose({ 11: shoulder, 13: elbowPt, 15: wrist, 23: hip, 27: ankle });
}

/** Front-on jumping jack: feet gap and left arm height in torso units (torso length 0.35). */
function jackPose(gap: number, arm: number): Landmark[] {
  const half = (gap * 0.35) / 2;
  return pose({
    11: [0.4, 0.27],
    12: [0.6, 0.27],
    23: [0.43, 0.62],
    24: [0.57, 0.62],
    15: [0.3, 0.27 + arm * 0.35],
    27: [0.5 - half, 0.95],
    28: [0.5 + half, 0.95],
  });
}

describe('phase-scoped rules between phases (review finding P1 #1)', () => {
  it('squat: a deep rep with a slow 2 s stand-up gets no warning', () => {
    const knee = [...hold(170, 800), ...ramp(170, 75, 900), ...hold(75, 300), ...ramp(75, 170, 2000), ...hold(170, 800)];
    const ev = run('squat', frames(knee, (v) => legPose(v)));
    expect(reps(ev)).toBe(1);
    expect(warnings(ev)).toEqual([]);
  });

  it('squat: any stand-up speed from 0.6 to 3 s keeps a deep rep clean, and a shallow rep still warns once', () => {
    fc.assert(
      fc.property(fc.integer({ min: 600, max: 3000 }), fc.integer({ min: 50, max: 95 }), fc.integer({ min: 101, max: 110 }), (upMs, deep, shallow) => {
        const cycle = (bottom: number) => [...ramp(170, bottom, 900), ...hold(bottom, 400), ...ramp(bottom, 170, upMs), ...hold(170, 600)];
        const knee = [...hold(170, 600), ...cycle(deep), ...cycle(shallow)];
        const ev = run('squat', frames(knee, (v) => legPose(v)));
        expect(reps(ev)).toBe(2);
        expect(warnings(ev)).toEqual(['shallow-depth']);
      }),
      { numRuns: 40 },
    );
  });

  it('push-up: a deep rep with a slow 2 s press gets no warning', () => {
    const elbow = [...hold(170, 800), ...ramp(170, 65, 800), ...hold(65, 300), ...ramp(65, 170, 2000), ...hold(170, 800)];
    const ev = run('push-up', frames(elbow, (v) => pushUpPose(v, 178)));
    expect(reps(ev)).toBe(1);
    expect(warnings(ev)).toEqual([]);
  });

  it('jumping jack: a slow 0.9 s landing with the arms coming down gets no warning', () => {
    type S = [number, number];
    const lerp = (a: S, b: S, ms: number): S[] => ramp(0, 1, ms).map((f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
    const still = (s: S, ms: number): S[] => hold(0, ms).map(() => s);
    const closed: S = [0.3, 0.8];
    const open: S = [1.6, -0.8];
    const steps = [...still(closed, 600), ...lerp(closed, open, 300), ...still(open, 600), ...lerp(open, closed, 900), ...still(closed, 600)];
    const ev = run(
      'jumping-jack',
      steps.map(([g, a], i) => ({ t: i * DT, landmarks: jackPose(g, a) })),
    );
    expect(reps(ev)).toBe(1);
    expect(warnings(ev)).toEqual([]);
  });
});

describe('push-up hips-sagging while getting into position (review finding P2 #9)', () => {
  it('does not fire on hands and knees with straight arms before the first rep', () => {
    const ev = run('push-up', frames(hold(0, 1500), () => pushUpPose(170, 100)));
    expect(warnings(ev)).toEqual([]);
  });

  it('still fires when the hips sag at the bottom of a rep', () => {
    const elbow = [...hold(170, 600), ...ramp(170, 65, 800), ...hold(65, 800), ...ramp(65, 170, 800)];
    const ev = run('push-up', frames(elbow, (v) => pushUpPose(v, v < 115 ? 150 : 178)));
    expect(warnings(ev)).toContain('hips-sagging');
  });
});

describe('lunge offsets do not depend on which way the user faces (review finding P1 #4)', () => {
  const mirror = (f: Frame): Frame => ({ ...f, landmarks: f.landmarks.map((l) => ({ ...l, x: 1 - l.x })) });
  const replayClip = (map: (f: Frame) => Frame) => {
    const engine = createEngine(getWorkout('lunge')!.spec);
    return [...replay(getFixture('lunge')!)].flatMap((f) => engine.push(map(f)));
  };
  const summary = (ev: MarrowEvent[]) => ev.filter((e) => e.type === 'rep' || e.type === 'form:warning').map((e) => [e.type, e.t, (e as { ruleId?: string }).ruleId]);

  it('the demo clip mirrored, as a camera sees a user facing the other way, gives the same reps and warnings', () => {
    const plain = replayClip((f) => f);
    expect(reps(plain)).toBe(5);
    expect(warnings(plain)).toEqual(['knee-past-ankle']);
    expect(summary(replayClip(mirror))).toEqual(summary(plain));
  });

  it.each([
    ['facing +x', (f: Frame) => f],
    ['facing -x', mirror],
  ])('%s: the knee past the ankle warns and a backward lean does not', (_, map) => {
    const at = (t: number, knee: number, shin: number, lean: number): Frame => map({ t, landmarks: lungeFrame(knee, shin, lean) });
    const knees = [...hold(172, 600), ...ramp(172, 80, 1000), ...hold(80, 1000), ...ramp(80, 172, 1000), ...hold(172, 600)];
    const sequence = (shin: number, lean: number) => knees.map((k, i) => at(i * DT, k, k < 115 ? shin : 3, k < 115 ? lean : 0));
    const engine = () => createEngine(getWorkout('lunge')!.spec);
    const knee = engine();
    expect(warnings(sequence(40, 5).flatMap((f) => knee.push(f)))).toEqual(['knee-past-ankle']);
    const back = engine();
    expect(warnings(sequence(12, -25).flatMap((f) => back.push(f)))).toEqual([]);
    const forward = engine();
    expect(warnings(sequence(12, 35).flatMap((f) => forward.push(f)))).toEqual(['torso-lean']);
  });
});
