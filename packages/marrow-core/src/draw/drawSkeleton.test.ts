import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Frame, Landmark } from '../types';
import { LM } from '../landmarks';
import { POSE_CONNECTIONS } from './connections';
import { drawSkeleton, type SkeletonStyle } from './drawSkeleton';

const style: SkeletonStyle = { boneColor: '#fff', jointColor: '#f00', lineWidth: 3, jointRadius: 4, minVisibility: 0.5 };

function fakeCtx() {
  const calls = { moveTo: 0, lineTo: 0, stroke: 0, arc: 0, fill: 0 };
  const ctx = {
    canvas: { width: 200, height: 100 },
    lineWidth: 0,
    lineCap: '',
    strokeStyle: '',
    fillStyle: '',
    beginPath() {},
    moveTo() {
      calls.moveTo++;
    },
    lineTo() {
      calls.lineTo++;
    },
    stroke() {
      calls.stroke++;
    },
    arc() {
      calls.arc++;
    },
    fill() {
      calls.fill++;
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, raw: ctx };
}

function frame(visibility: number): Frame {
  const lm: Landmark = { x: 0.5, y: 0.5, z: 0, visibility };
  return { t: 0, landmarks: Array.from({ length: 33 }, () => ({ ...lm })) };
}

describe('POSE_CONNECTIONS', () => {
  it('only references valid landmark indices', () => {
    for (const [a, b] of POSE_CONNECTIONS) {
      expect(a).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThan(33);
      expect(a).not.toBe(b);
    }
  });
});

describe('drawSkeleton', () => {
  it('draws every bone and joint when all are visible', () => {
    const { ctx, calls, raw } = fakeCtx();
    drawSkeleton(ctx, frame(1), style);
    expect(calls.stroke).toBe(POSE_CONNECTIONS.length);
    expect(calls.arc).toBe(33);
    expect(calls.fill).toBe(33);
    expect(raw.lineWidth).toBe(3);
    expect(raw.strokeStyle).toBe('#fff');
    expect(raw.fillStyle).toBe('#f00');
  });

  it('skips landmarks below minVisibility and the bones that touch them', () => {
    const { ctx, calls } = fakeCtx();
    drawSkeleton(ctx, frame(0.2), style);
    expect(calls.stroke).toBe(0);
    expect(calls.arc).toBe(0);

    const f = frame(1);
    f.landmarks[15]!.visibility = 0.1; // leftWrist
    const second = fakeCtx();
    drawSkeleton(second.ctx, f, style);
    const touching = POSE_CONNECTIONS.filter(([a, b]) => a === 15 || b === 15).length;
    expect(second.calls.stroke).toBe(POSE_CONNECTIONS.length - touching);
    expect(second.calls.arc).toBe(32);
  });

  it('defaults minVisibility to 0.5', () => {
    const { ctx, calls } = fakeCtx();
    const { minVisibility: _unused, ...rest } = style;
    drawSkeleton(ctx, frame(0.4), rest);
    expect(calls.arc).toBe(0);
  });

  it('scales normalised coordinates by the canvas size', () => {
    const pts: Array<[number, number]> = [];
    const { ctx, raw } = fakeCtx();
    (raw as { arc: (x: number, y: number) => void }).arc = (x, y) => pts.push([x, y]);
    drawSkeleton(ctx, frame(1), style);
    expect(pts[0]).toEqual([100, 50]);
  });

  it('does not throw on an empty frame and draws nothing', () => {
    const { ctx, calls } = fakeCtx();
    expect(() => drawSkeleton(ctx, { t: 0, landmarks: [] }, style)).not.toThrow();
    expect(calls).toEqual({ moveTo: 0, lineTo: 0, stroke: 0, arc: 0, fill: 0 });
  });
});

/** A canvas stand-in that behaves like a real 2D context where it matters: negative radii throw. */
function strictCtx(width = 640, height = 480) {
  const log = {
    composite: [] as string[],
    colours: new Set<string>(),
    arcs: 0,
    ellipses: 0,
    strokes: 0,
    fills: 0,
    curves: 0,
    closed: 0,
    depth: 0,
    maxDepth: 0,
  };
  let composite = 'source-over';
  let fill = '';
  let stroke = '';
  const check = (...n: number[]) => {
    for (const v of n) if (typeof v !== 'number') throw new TypeError('not a number');
  };
  const ctx = {
    canvas: { width, height },
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    get globalCompositeOperation() {
      return composite;
    },
    set globalCompositeOperation(v: string) {
      composite = v;
      log.composite.push(v);
    },
    get fillStyle() {
      return fill;
    },
    set fillStyle(v: string) {
      fill = v;
      log.colours.add(v);
    },
    get strokeStyle() {
      return stroke;
    },
    set strokeStyle(v: string) {
      stroke = v;
      log.colours.add(v);
    },
    save() {
      log.depth++;
      log.maxDepth = Math.max(log.maxDepth, log.depth);
    },
    restore() {
      log.depth--;
      composite = 'source-over';
    },
    beginPath() {},
    closePath() {
      log.closed++;
    },
    moveTo(x: number, y: number) {
      check(x, y);
    },
    lineTo(x: number, y: number) {
      check(x, y);
    },
    quadraticCurveTo(a: number, b: number, c: number, d: number) {
      check(a, b, c, d);
      log.curves++;
    },
    arc(x: number, y: number, r: number) {
      check(x, y, r);
      if (r < 0) throw new RangeError('negative radius');
      log.arcs++;
    },
    ellipse(x: number, y: number, rx: number, ry: number) {
      check(x, y, rx, ry);
      if (rx < 0 || ry < 0) throw new RangeError('negative radius');
      log.ellipses++;
    },
    stroke() {
      log.strokes++;
    },
    fill() {
      log.fills++;
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, log, raw: ctx };
}

/** A person standing facing the camera, roughly in the middle of a 640x480 picture. */
function standing(): Frame {
  const xy: Array<[number, number]> = [
    [0.5, 0.18], // nose
    [0.49, 0.165], [0.485, 0.165], [0.48, 0.165], // left eye inner/eye/outer (image left = person's right? fine)
    [0.51, 0.165], [0.515, 0.165], [0.52, 0.165],
    [0.47, 0.175], [0.53, 0.175], // ears
    [0.49, 0.2], [0.51, 0.2], // mouth
    [0.43, 0.27], [0.57, 0.27], // shoulders
    [0.4, 0.4], [0.6, 0.4], // elbows
    [0.39, 0.52], [0.61, 0.52], // wrists
    [0.385, 0.55], [0.615, 0.55], [0.39, 0.56], [0.61, 0.56], [0.395, 0.54], [0.605, 0.54],
    [0.46, 0.55], [0.54, 0.55], // hips
    [0.455, 0.72], [0.545, 0.72], // knees
    [0.45, 0.88], [0.55, 0.88], // ankles
    [0.445, 0.9], [0.555, 0.9], [0.44, 0.92], [0.56, 0.92],
  ];
  return { t: 0, landmarks: xy.map(([x, y]) => ({ x, y, z: 0, visibility: 1 })) };
}

const bones: SkeletonStyle = { ...style, shape: 'bones' };

describe("drawSkeleton shape: 'bones'", () => {
  it('draws a skull, ribcage, pelvis and limb bones for a standing pose', () => {
    const { ctx, log } = strictCtx();
    expect(() => drawSkeleton(ctx, standing(), bones)).not.toThrow();
    expect(log.composite).toContain('destination-out'); // skull and pelvis cut-outs
    expect(log.closed).toBe(2); // the jaw and the nose cavity are the only closed paths
    expect(log.curves).toBeGreaterThanOrEqual(10); // ribs (5 pairs) plus the jaw
    expect(log.ellipses).toBeGreaterThanOrEqual(6); // cranium, two eye sockets, pelvis
    expect(log.arcs).toBeGreaterThan(8 * 4); // four knobs on each of the eight limb bones
    expect(log.depth).toBe(0);
  });

  it('uses only the caller colours', () => {
    const { ctx, log } = strictCtx();
    drawSkeleton(ctx, standing(), bones);
    for (const c of log.colours) expect([style.boneColor, style.jointColor]).toContain(c);
  });

  it('leaves no skull when the head landmarks are hidden', () => {
    const f = standing();
    for (let i = 0; i <= 10; i++) f.landmarks[i]!.visibility = 0.1;
    const { ctx, log } = strictCtx();
    drawSkeleton(ctx, f, bones);
    expect(log.closed).toBe(0);
    expect(log.arcs).toBeGreaterThan(0); // the body is still drawn
  });

  it('keeps the spine, ribcage and pelvis when the far-side shoulder and hip are hidden (side-on view)', () => {
    for (const hidden of [
      [LM.rightShoulder, LM.rightHip],
      [LM.leftShoulder, LM.leftHip],
      [LM.rightShoulder],
      [LM.leftHip],
    ]) {
      const f = standing();
      for (const i of hidden) f.landmarks[i]!.visibility = 0.1;
      const { ctx, log } = strictCtx();
      drawSkeleton(ctx, f, bones);
      expect(log.curves).toBeGreaterThanOrEqual(10 + 3); // five rib pairs plus the jaw
      expect(log.ellipses).toBeGreaterThanOrEqual(4); // cranium, eye sockets, at least one hip wing
      expect(log.depth).toBe(0);
    }
  });

  it('draws a torso from one shoulder and one hip alone', () => {
    const f = standing();
    for (let i = 0; i < 33; i++) if (i !== LM.leftShoulder && i !== LM.leftHip) f.landmarks[i]!.visibility = 0;
    const { ctx, log } = strictCtx();
    drawSkeleton(ctx, f, bones);
    expect(log.curves).toBe(10);
    expect(log.closed).toBe(0);
  });

  it('draws nothing when nothing is visible, and nothing for an empty frame', () => {
    const a = strictCtx();
    drawSkeleton(a.ctx, frame(0.2), bones);
    expect(a.log.arcs + a.log.ellipses + a.log.strokes + a.log.fills).toBe(0);
    const b = strictCtx();
    expect(() => drawSkeleton(b.ctx, { t: 0, landmarks: [] }, bones)).not.toThrow();
    expect(b.log.arcs + b.log.ellipses + b.log.strokes + b.log.fills).toBe(0);
  });

  it('keeps stick mode as the default', () => {
    const a = fakeCtx();
    const b = fakeCtx();
    drawSkeleton(a.ctx, frame(1), style);
    drawSkeleton(b.ctx, frame(1), { ...style, shape: 'stick' });
    expect(a.calls).toEqual(b.calls);
    expect(a.calls.stroke).toBe(POSE_CONNECTIONS.length);
  });

  it('never throws and always restores the context, whatever the landmarks', () => {
    const num = fc.oneof(
      fc.double({ min: -2, max: 3, noNaN: true }),
      fc.constantFrom(Number.NaN, Infinity, -Infinity, 0, 1, 1e12),
    );
    const lm = fc.record({ x: num, y: num, z: num, visibility: fc.oneof(fc.double({ min: 0, max: 1 }), fc.constant(Number.NaN)) });
    fc.assert(
      fc.property(
        fc.array(lm, { maxLength: 40 }),
        fc.double({ min: 0, max: 30, noNaN: true }),
        fc.nat({ max: 2000 }),
        fc.nat({ max: 2000 }),
        (landmarks, lineWidth, w, h) => {
          const { ctx, log } = strictCtx(w, h);
          drawSkeleton(ctx, { t: 0, landmarks }, { ...bones, lineWidth });
          expect(log.depth).toBe(0);
        },
      ),
      { numRuns: 400 },
    );
  });

  it('never throws on jittered real poses', () => {
    fc.assert(
      fc.property(fc.array(fc.double({ min: -0.3, max: 0.3, noNaN: true }), { minLength: 66, maxLength: 66 }), (j) => {
        const f = standing();
        f.landmarks.forEach((p, i) => {
          p.x += j[i * 2]!;
          p.y += j[i * 2 + 1]!;
        });
        const { ctx, log } = strictCtx();
        drawSkeleton(ctx, f, bones);
        expect(log.depth).toBe(0);
      }),
      { numRuns: 300 },
    );
  });
});
