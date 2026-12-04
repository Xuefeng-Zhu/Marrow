import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { bodyScale } from '../geometry';
import { LM } from '../landmarks';
import { parseMovementSpec } from '../spec/parse';
import type { MovementSpec } from '../spec/schema';
import type { Frame, Landmark } from '../types';
import { evaluateMetrics } from './metrics';

const RUNS = { numRuns: 100 };

function spec(overrides: Record<string, unknown> = {}): MovementSpec {
  const r = parseMovementSpec({
    version: 1,
    id: 'metrics-test',
    name: 'Metrics test',
    metrics: {
      elbow: { kind: 'angle', points: ['leftShoulder', 'leftElbow', 'leftWrist'] },
      elbowXy: { kind: 'angle', points: ['leftShoulder', 'leftElbow', 'leftWrist'], plane: 'xy' },
      reach: { kind: 'distance', points: ['leftWrist', 'leftHip'] },
      drift: { kind: 'offset', points: ['leftElbow', 'leftHip'], axis: 'x' },
      lift: { kind: 'offset', points: ['leftElbow', 'leftHip'], axis: 'y' },
    },
    phases: [
      { id: 'a', metric: 'elbow', min: 0, max: 90 },
      { id: 'b', metric: 'elbow', min: 100, max: 180 },
    ],
    ...overrides,
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.spec;
}

/** A frame with a torso of length 0.4 and a left arm. All landmarks are visible. */
function frame(overrides: Record<number, Partial<Landmark>> = {}): Frame {
  const landmarks: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
  const set = (i: number, x: number, y: number, z = 0) => {
    landmarks[i] = { x, y, z, visibility: 1 };
  };
  // Mid-shoulder (0.5, 0.2) to mid-hip (0.5, 0.6): torso length 0.4.
  set(LM.leftShoulder, 0.4, 0.2);
  set(LM.rightShoulder, 0.6, 0.2);
  set(LM.leftHip, 0.4, 0.6);
  set(LM.rightHip, 0.6, 0.6);
  set(LM.leftElbow, 0.3, 0.4);
  set(LM.leftWrist, 0.3, 0.2); // wrist is straight above the elbow
  for (const [i, v] of Object.entries(overrides)) landmarks[Number(i)] = { ...landmarks[Number(i)]!, ...v };
  return { t: 0, landmarks };
}

describe('evaluateMetrics', () => {
  it('evaluates an angle metric in degrees', () => {
    const v = evaluateMetrics(spec(), frame());
    // Rays from the elbow (0.3,0.4): to the shoulder (0.1,-0.2), to the wrist (0,-0.2).
    const expected = (Math.atan(0.1 / 0.2) * 180) / Math.PI;
    expect(v.elbow).toBeCloseTo(expected, 6);
  });

  it('measures a straight 90 degree elbow', () => {
    const f = frame({ [LM.leftShoulder]: { x: 0.5, y: 0.4 } }); // shoulder to the right of elbow
    expect(evaluateMetrics(spec(), f).elbow).toBeCloseTo(90, 6);
  });

  it('honours the xy plane for angles', () => {
    const f = frame({
      [LM.leftShoulder]: { x: 0.5, y: 0.4, z: 0.3 },
      [LM.leftWrist]: { z: -0.2 },
    });
    const v = evaluateMetrics(spec(), f);
    expect(v.elbowXy).toBeCloseTo(90, 6);
    expect(v.elbow).not.toBeCloseTo(90, 3);
  });

  it('normalises distance by the torso length', () => {
    const v = evaluateMetrics(spec(), frame());
    // wrist (0.3,0.2) to hip (0.4,0.6), torso 0.4.
    expect(v.reach).toBeCloseTo(Math.hypot(0.1, 0.4) / 0.4, 9);
  });

  it('gives a signed offset along the axis, normalised', () => {
    const v = evaluateMetrics(spec(), frame());
    expect(v.drift).toBeCloseTo((0.3 - 0.4) / 0.4, 9);
    expect(v.lift).toBeCloseTo((0.4 - 0.6) / 0.4, 9);
  });

  it('returns NaN when a used landmark is below minVisibility', () => {
    const f = frame({ [LM.leftWrist]: { visibility: 0.2 } });
    const v = evaluateMetrics(spec(), f);
    expect(v.elbow).toBeNaN();
    expect(v.elbowXy).toBeNaN();
    expect(v.reach).toBeNaN();
    expect(v.drift).not.toBeNaN();
  });

  it('uses the spec minVisibility, default 0.5, and accepts equality', () => {
    const f = frame({ [LM.leftWrist]: { visibility: 0.5 } });
    expect(evaluateMetrics(spec(), f).elbow).not.toBeNaN();
    const g = frame({ [LM.leftWrist]: { visibility: 0.7 } });
    expect(evaluateMetrics(spec({ minVisibility: 0.8 }), g).elbow).toBeNaN();
    expect(evaluateMetrics(spec({ minVisibility: 0.6 }), g).elbow).not.toBeNaN();
  });

  it('returns NaN for normalised metrics when a torso landmark is not visible', () => {
    const f = frame({ [LM.rightHip]: { visibility: 0.1 } });
    const v = evaluateMetrics(spec(), f);
    expect(v.reach).toBeNaN();
    expect(v.drift).toBeNaN();
    expect(v.elbow).not.toBeNaN();
  });

  it('returns NaN for normalised metrics when the torso has zero length', () => {
    const f = frame({
      [LM.leftShoulder]: { x: 0.5, y: 0.6 },
      [LM.rightShoulder]: { x: 0.5, y: 0.6 },
    });
    const v = evaluateMetrics(spec(), f);
    expect(v.reach).toBeNaN();
    expect(v.drift).toBeNaN();
  });

  it('returns NaN for a degenerate angle and for a short landmark array', () => {
    const f = frame({ [LM.leftWrist]: { x: 0.3, y: 0.4 } });
    expect(evaluateMetrics(spec(), f).elbow).toBeNaN();
    const short: Frame = { t: 0, landmarks: [] };
    const v = evaluateMetrics(spec(), short);
    for (const x of Object.values(v)) expect(x).toBeNaN();
  });

  it('returns NaN for non-finite landmark coordinates', () => {
    const f = frame({ [LM.leftWrist]: { x: Number.NaN } });
    expect(evaluateMetrics(spec(), f).elbow).toBeNaN();
  });

  it('P5 (normalisation, metric layer): distance and offset metrics are unchanged by uniform scaling', () => {
    const coord = fc.double({ min: 0.05, max: 0.95, noNaN: true });
    const pt = fc.record({ x: coord, y: coord, z: fc.double({ min: -0.5, max: 0.5, noNaN: true }) });
    fc.assert(
      fc.property(
        fc.array(pt, { minLength: 33, maxLength: 33 }),
        fc.double({ min: 0.1, max: 10, noNaN: true }),
        (pts, k) => {
          const f: Frame = { t: 0, landmarks: pts.map((p) => ({ ...p, visibility: 1 })) };
          const g: Frame = {
            t: 0,
            landmarks: f.landmarks.map((l) => ({ x: l.x * k, y: l.y * k, z: l.z * k, visibility: 1 })),
          };
          fc.pre(bodyScale(f) > 0.05); // avoid near-degenerate torsos, where float error dominates
          const a = evaluateMetrics(spec(), f);
          const b = evaluateMetrics(spec(), g);
          for (const name of ['reach', 'drift', 'lift']) {
            if (Number.isNaN(a[name]!)) {
              expect(b[name]).toBeNaN();
            } else {
              expect(b[name]!).toBeCloseTo(a[name]!, 6);
            }
          }
        },
      ),
      RUNS,
    );
  });
});

describe('aspect correction (frame.aspect)', () => {
  /** Joint positions in pixels, converted to MediaPipe normalised coordinates for a w x h frame. */
  function pixelFrame(w: number, h: number, px: Record<number, [number, number, number?]>, aspect?: number): Frame {
    const f = frame();
    for (const [i, [x, y, z = 0]] of Object.entries(px)) {
      // MediaPipe: x and z are divided by the width, y by the height.
      f.landmarks[Number(i)] = { x: x / w, y: y / h, z: z / w, visibility: 1 };
    }
    return aspect === undefined ? f : { ...f, aspect };
  }

  it('measures a true 135 degree elbow on a 1280x720 frame as 135, not ~150.6', () => {
    const elbow: [number, number] = [640, 360];
    // Shoulder straight above the elbow, wrist 135 degrees from it.
    const shoulder: [number, number] = [640, 360 - 200];
    const wrist: [number, number] = [640 + 200 * Math.sin((135 * Math.PI) / 180), 360 - 200 * Math.cos((135 * Math.PI) / 180)];
    const px = { [LM.leftShoulder]: shoulder, [LM.leftElbow]: elbow, [LM.leftWrist]: wrist };
    expect(evaluateMetrics(spec(), pixelFrame(1280, 720, px)).elbowXy).toBeCloseTo(150.64, 1);
    const v = evaluateMetrics(spec(), pixelFrame(1280, 720, px, 1280 / 720));
    expect(v.elbowXy).toBeCloseTo(135, 6);
    expect(v.elbow).toBeCloseTo(135, 6);
  });

  it('P-aspect: angles, distances and offsets match pixel space for any frame size', () => {
    const coord = fc.integer({ min: 0, max: 2000 });
    const pt = fc.tuple(coord, coord, fc.integer({ min: -500, max: 500 }));
    fc.assert(
      fc.property(
        fc.integer({ min: 160, max: 3840 }),
        fc.integer({ min: 160, max: 3840 }),
        pt,
        pt,
        pt,
        (w, h, a, b, c) => {
          const s = spec();
          const px: Record<number, [number, number, number?]> = {
            [LM.leftShoulder]: a,
            [LM.rightShoulder]: [1200, 300],
            [LM.leftHip]: [800, 1500],
            [LM.rightHip]: [1200, 1500],
            [LM.leftElbow]: b,
            [LM.leftWrist]: c,
          };
          const v = evaluateMetrics(s, pixelFrame(w, h, px, w / h));
          // The same scene in pixel space (scaled by 1/h, which leaves angles and torso ratios unchanged).
          const ref = evaluateMetrics(s, pixelFrame(h, h, px));
          for (const k of Object.keys(s.metrics)) {
            if (Number.isNaN(ref[k]!)) expect(v[k]).toBeNaN();
            else expect(v[k]).toBeCloseTo(ref[k]!, 6);
          }
        },
      ),
      RUNS,
    );
  });

  // Property 5 (R3.8): normalisation must still hold once metrics are aspect-corrected.
  it('P5 (normalisation, with aspect): distance and offset metrics are unchanged by uniform scaling at any aspect', () => {
    const coord = fc.double({ min: 0.05, max: 0.95, noNaN: true });
    const pt = fc.record({ x: coord, y: coord, z: fc.double({ min: -0.5, max: 0.5, noNaN: true }) });
    fc.assert(
      fc.property(
        fc.array(pt, { minLength: 33, maxLength: 33 }),
        fc.double({ min: 0.1, max: 10, noNaN: true }),
        fc.double({ min: 0.25, max: 4, noNaN: true }),
        (pts, k, aspect) => {
          const f: Frame = { t: 0, landmarks: pts.map((p) => ({ ...p, visibility: 1 })), aspect };
          const g: Frame = {
            t: 0,
            landmarks: f.landmarks.map((l) => ({ x: l.x * k, y: l.y * k, z: l.z * k, visibility: 1 })),
            aspect,
          };
          // Avoid near-degenerate torsos in the corrected space, where float error dominates.
          fc.pre(bodyScale({ t: 0, landmarks: f.landmarks.map((l) => ({ ...l, x: l.x * aspect, z: l.z * aspect })) }) > 0.05);
          const a = evaluateMetrics(spec(), f);
          const b = evaluateMetrics(spec(), g);
          for (const name of ['reach', 'drift', 'lift']) {
            if (Number.isNaN(a[name]!)) expect(b[name]).toBeNaN();
            else expect(b[name]!).toBeCloseTo(a[name]!, 6);
          }
        },
      ),
      RUNS,
    );
  });

  it('treats a missing aspect as 1 and does not mutate the frame', () => {
    const f = frame();
    const before = JSON.stringify(f);
    expect(evaluateMetrics(spec(), { ...f, aspect: 1 })).toEqual(evaluateMetrics(spec(), f));
    evaluateMetrics(spec(), { ...f, aspect: 2 });
    expect(JSON.stringify(f)).toBe(before);
  });
});

describe('offset relative to facing (review finding: lunge offsets point the wrong way on a real camera)', () => {
  const facingSpec = () =>
    spec({
      metrics: {
        elbow: { kind: 'angle', points: ['leftShoulder', 'leftElbow', 'leftWrist'] },
        shift: { kind: 'offset', points: ['leftKnee', 'leftAnkle'], axis: 'x', facing: ['leftFootIndex', 'leftHeel'] },
        raw: { kind: 'offset', points: ['leftKnee', 'leftAnkle'], axis: 'x' },
      },
    });
  const mirror = (f: Frame): Frame => ({ ...f, landmarks: f.landmarks.map((l) => ({ ...l, x: 1 - l.x })) });
  /** Knee `dx` ahead of the ankle, toes pointing +x. */
  const footFrame = (dx: number): Frame =>
    frame({
      [LM.leftAnkle]: { x: 0.5, y: 0.9 },
      [LM.leftKnee]: { x: 0.5 + dx, y: 0.7 },
      [LM.leftHeel]: { x: 0.48, y: 0.92 },
      [LM.leftFootIndex]: { x: 0.56, y: 0.93 },
    });

  it('is positive towards the facing direction, whichever way the person faces', () => {
    const s = facingSpec();
    const right = evaluateMetrics(s, footFrame(0.1));
    const left = evaluateMetrics(s, mirror(footFrame(0.1)));
    expect(right.shift).toBeCloseTo(0.25, 9);
    expect(left.shift).toBeCloseTo(0.25, 9);
    expect(left.raw).toBeCloseTo(-0.25, 9);
  });

  it('is NaN when the facing landmarks are hidden or level in x', () => {
    const s = facingSpec();
    const hidden = footFrame(0.1);
    hidden.landmarks[LM.leftHeel] = { ...hidden.landmarks[LM.leftHeel]!, visibility: 0 };
    expect(evaluateMetrics(s, hidden).shift).toBeNaN();
    const level = footFrame(0.1);
    level.landmarks[LM.leftHeel] = { ...level.landmarks[LM.leftHeel]!, x: 0.56 };
    expect(evaluateMetrics(s, level).shift).toBeNaN();
  });

  it('P-facing: a facing-relative offset is unchanged by mirroring the frame horizontally, at any aspect', () => {
    const pt = fc.record({ x: fc.double({ min: 0, max: 1, noNaN: true }), y: fc.double({ min: 0, max: 1, noNaN: true }) });
    fc.assert(
      fc.property(pt, pt, pt, pt, fc.double({ min: 0.5, max: 2, noNaN: true }), (knee, ankle, heel, toe, aspect) => {
        fc.pre(Math.abs(toe.x - heel.x) > 1e-3);
        const f: Frame = {
          ...frame({ [LM.leftKnee]: knee, [LM.leftAnkle]: ankle, [LM.leftHeel]: heel, [LM.leftFootIndex]: toe }),
          aspect,
        };
        const s = facingSpec();
        const a = evaluateMetrics(s, f).shift!;
        const b = evaluateMetrics(s, mirror(f)).shift!;
        expect(b).toBeCloseTo(a, 9);
        expect(Math.abs(a)).toBeCloseTo(Math.abs(evaluateMetrics(s, f).raw!), 9);
      }),
      RUNS,
    );
  });
});
