import type { Frame } from '../types';
import { LM } from '../landmarks';
import { POSE_CONNECTIONS } from './connections';

/** Caller-supplied look of the skeleton. The core hard-codes no theme. */
export type SkeletonStyle = {
  /** Stroke colour of the bones (any CSS colour). */
  boneColor: string;
  /** Fill colour of the joints. */
  jointColor: string;
  /** Bone width in canvas pixels. */
  lineWidth: number;
  /** Joint radius in canvas pixels. */
  jointRadius: number;
  /** Landmarks with lower visibility are skipped, and so are bones touching them. Default 0.5. */
  minVisibility?: number;
  /**
   * `'stick'` (default) draws lines between landmarks with a dot on each joint. `'bones'` draws a
   * cartoon skeleton: a skull, a spine with a ribcage, a pelvis, and knobbly limb bones. Both use only
   * the colours and sizes above. In `'bones'` the skull's eye sockets, nose and teeth are cut out of
   * the canvas (`destination-out`), so whatever sits behind a transparent canvas shows through them.
   */
  shape?: 'stick' | 'bones';
};

/**
 * Draw a frame's skeleton onto a canvas. Landmarks are normalised, so they are scaled by the
 * canvas size. An empty frame draws nothing and does not throw.
 */
export function drawSkeleton(ctx: CanvasRenderingContext2D, frame: Frame, style: SkeletonStyle): void {
  if (frame.landmarks.length === 0) return;
  if (style.shape === 'bones') drawBones(ctx, frame, style);
  else drawStick(ctx, frame, style);
}

function drawStick(ctx: CanvasRenderingContext2D, frame: Frame, style: SkeletonStyle): void {
  const lms = frame.landmarks;
  const min = style.minVisibility ?? 0.5;
  const { width, height } = ctx.canvas;
  const visible = (i: number): boolean => {
    const p = lms[i];
    return p !== undefined && p.visibility >= min;
  };

  ctx.lineWidth = style.lineWidth;
  ctx.lineCap = 'round';
  ctx.strokeStyle = style.boneColor;
  for (const [a, b] of POSE_CONNECTIONS) {
    if (!visible(a) || !visible(b)) continue;
    const pa = lms[a]!;
    const pb = lms[b]!;
    ctx.beginPath();
    ctx.moveTo(pa.x * width, pa.y * height);
    ctx.lineTo(pb.x * width, pb.y * height);
    ctx.stroke();
  }

  ctx.fillStyle = style.jointColor;
  for (let i = 0; i < lms.length; i++) {
    if (!visible(i)) continue;
    const p = lms[i]!;
    ctx.beginPath();
    ctx.arc(p.x * width, p.y * height, style.jointRadius, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ---------------------------------------------------------------------------------------------
// 'bones' shape

type P = { x: number; y: number };

const add = (a: P, b: P): P => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y });
const mul = (a: P, k: number): P => ({ x: a.x * k, y: a.y * k });
const mid = (a: P, b: P): P => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const len = (a: P): number => Math.hypot(a.x, a.y);
const fin = (n: number): boolean => Number.isFinite(n);
const okP = (p: P): boolean => fin(p.x) && fin(p.y);
/** A positive, finite size, or 0 when the input is not usable. */
const size = (n: number): number => (fin(n) && n > 0 ? n : 0);

const LIMBS: ReadonlyArray<readonly [number, number]> = [
  [LM.leftShoulder, LM.leftElbow],
  [LM.leftElbow, LM.leftWrist],
  [LM.rightShoulder, LM.rightElbow],
  [LM.rightElbow, LM.rightWrist],
  [LM.leftHip, LM.leftKnee],
  [LM.leftKnee, LM.leftAnkle],
  [LM.rightHip, LM.rightKnee],
  [LM.rightKnee, LM.rightAnkle],
];
const HANDS: ReadonlyArray<readonly [number, readonly number[]]> = [
  [LM.leftWrist, [LM.leftIndex, LM.leftPinky, LM.leftThumb]],
  [LM.rightWrist, [LM.rightIndex, LM.rightPinky, LM.rightThumb]],
];
const FEET: ReadonlyArray<readonly [number, number, number]> = [
  [LM.leftAnkle, LM.leftFootIndex, LM.leftHeel],
  [LM.rightAnkle, LM.rightFootIndex, LM.rightHeel],
];
const HEAD = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

function drawBones(ctx: CanvasRenderingContext2D, frame: Frame, style: SkeletonStyle): void {
  const lms = frame.landmarks;
  const min = style.minVisibility ?? 0.5;
  const { width, height } = ctx.canvas;
  const W = size(width);
  const H = size(height);
  const lw = size(style.lineWidth) || 1;
  if (W === 0 || H === 0) return;

  /** The landmark in canvas pixels, or null when it is missing, hidden, or not a finite number. */
  const pt = (i: number): P | null => {
    const l = lms[i];
    if (!l || !(l.visibility >= min)) return null;
    const p = { x: l.x * W, y: l.y * H };
    return okP(p) ? p : null;
  };

  ctx.save();
  try {
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = style.boneColor;
    ctx.fillStyle = style.boneColor;

    const ls = pt(LM.leftShoulder);
    const rs = pt(LM.rightShoulder);
    const lh = pt(LM.leftHip);
    const rh = pt(LM.rightHip);
    // With the far side hidden (a side-on view), the visible shoulder or hip stands in for the pair.
    const shoulders = [ls, rs].filter((p): p is P => p !== null);
    const hips = [lh, rh].filter((p): p is P => p !== null);
    const neckBase = ls && rs ? mid(ls, rs) : (shoulders[0] ?? null);
    const pelvisMid = lh && rh ? mid(lh, rh) : (hips[0] ?? null);
    const shoulderW = ls && rs ? len(sub(ls, rs)) : 0;

    // Torso: spine, ribcage, pelvis.
    if (neckBase && pelvisMid) drawTorso(ctx, neckBase, pelvisMid, ls && rs ? sub(ls, rs) : null, hips, lw);
    else if (pelvisMid) drawPelvis(ctx, pelvisMid, hips, null, lw, 0);

    // Clavicles: from the base of the neck out to each shoulder (none when only one shoulder shows).
    if (ls && rs && neckBase) {
      bone(ctx, neckBase, ls, lw * 0.8);
      bone(ctx, neckBase, rs, lw * 0.8);
    }

    // Legs and feet.
    for (const [a, b] of LIMBS.slice(4)) {
      const pa = pt(a);
      const pb = pt(b);
      if (pa && pb) bone(ctx, pa, pb, lw);
    }
    for (const [ankle, toe, heel] of FEET) {
      const pa = pt(ankle);
      if (!pa) continue;
      const pt2 = pt(toe);
      const ph = pt(heel);
      if (pt2) bone(ctx, ph ?? pa, pt2, lw * 0.6);
      if (ph) bone(ctx, pa, ph, lw * 0.5);
    }

    // Skull, with the neck under it.
    drawSkull(ctx, lms.length, pt, neckBase, shoulderW, lw, style);

    // Arms and hands last, so a hand in front of the face stays visible.
    for (const [a, b] of LIMBS.slice(0, 4)) {
      const pa = pt(a);
      const pb = pt(b);
      if (pa && pb) bone(ctx, pa, pb, lw);
    }
    for (const [wrist, tips] of HANDS) {
      const pw = pt(wrist);
      if (!pw) continue;
      for (const t of tips) {
        const pf = pt(t);
        if (pf) bone(ctx, pw, pf, lw * 0.45);
      }
      ctx.fillStyle = style.jointColor;
      disc(ctx, pw, Math.max(lw * 0.5, size(style.jointRadius) * 0.6));
      ctx.fillStyle = style.boneColor;
    }
  } finally {
    ctx.restore();
  }
}

/** A filled circle; skipped when the centre or radius is not usable. */
function disc(ctx: CanvasRenderingContext2D, c: P, r: number): void {
  const rr = size(r);
  if (!okP(c) || rr === 0) return;
  ctx.beginPath();
  ctx.arc(c.x, c.y, rr, 0, Math.PI * 2);
  ctx.fill();
}

/** A filled ellipse rotated by `rot`; skipped when anything is not usable. */
function oval(ctx: CanvasRenderingContext2D, c: P, rx: number, ry: number, rot: number): void {
  const a = size(rx);
  const b = size(ry);
  if (!okP(c) || a === 0 || b === 0 || !fin(rot)) return;
  ctx.beginPath();
  ctx.ellipse(c.x, c.y, a, b, rot, 0, Math.PI * 2);
  ctx.fill();
}

/** A straight stroke. */
function line(ctx: CanvasRenderingContext2D, a: P, b: P, w: number): void {
  const ww = size(w);
  if (!okP(a) || !okP(b) || ww === 0) return;
  ctx.lineWidth = ww;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

/** A cartoon bone from a to b: a shaft with two knobs at each end. */
function bone(ctx: CanvasRenderingContext2D, a: P, b: P, w: number): void {
  const d = sub(b, a);
  const L = len(d);
  if (!fin(L)) return;
  const knob = w * 0.62;
  if (L < knob * 2) {
    disc(ctx, mid(a, b), knob * 1.2);
    return;
  }
  const u = mul(d, 1 / L);
  const n = { x: -u.y, y: u.x };
  // Pull the knobs in a little so neighbouring bones meet at the joint without a blob.
  const inset = Math.min(knob * 0.9, L * 0.2);
  const ea = add(a, mul(u, inset));
  const eb = sub(b, mul(u, inset));
  line(ctx, ea, eb, w * 0.95);
  for (const e of [ea, eb]) {
    disc(ctx, add(e, mul(n, knob * 0.72)), knob);
    disc(ctx, sub(e, mul(n, knob * 0.72)), knob);
  }
}

/**
 * Spine, ribcage and pelvis from the base of the neck (`top`) to the middle of the hips (`bottom`).
 * `across` is right shoulder to left shoulder when both show, else null (a side-on view).
 */
function drawTorso(ctx: CanvasRenderingContext2D, top: P, bottom: P, across: P | null, hips: P[], lw: number): void {
  const axis = sub(bottom, top);
  const T = len(axis);
  if (!fin(T) || T < 1e-6) {
    drawPelvis(ctx, bottom, hips, null, lw, 0);
    return;
  }
  const down = mul(axis, 1 / T);
  // Unit vector across the body, pointing from the right shoulder towards the left one when known.
  let side = { x: -down.y, y: down.x };
  if (across && across.x * side.x + across.y * side.y < 0) side = mul(side, -1);
  const shoulderHalf = Math.max(across ? len(across) / 2 : 0, T * 0.24);

  // Ribcage: curved rib pairs hanging from the upper half of the spine, then a sternum.
  const ribs = [0.95, 1.0, 0.96, 0.86, 0.72];
  ctx.lineWidth = lw * 0.62;
  for (let k = 0; k < ribs.length; k++) {
    const s = 0.12 + k * 0.095;
    const root = add(top, mul(down, T * s));
    const reach = shoulderHalf * 0.82 * ribs[k]!;
    for (const sign of [1, -1]) {
      const out = mul(side, reach * sign);
      const ctrl = add(add(root, mul(out, 1.05)), mul(down, -T * 0.05));
      const end = add(add(root, out), mul(down, T * 0.075));
      if (!okP(root) || !okP(ctrl) || !okP(end)) continue;
      ctx.beginPath();
      ctx.moveTo(root.x, root.y);
      ctx.quadraticCurveTo(ctrl.x, ctrl.y, end.x, end.y);
      ctx.stroke();
    }
  }
  line(ctx, add(top, mul(down, T * 0.1)), add(top, mul(down, T * 0.5)), lw * 0.9);

  // Spine: a column with a vertebra knob every so often.
  line(ctx, top, bottom, lw * 0.7);
  const count = Math.max(3, Math.min(18, Math.round(T / (lw * 2.6))));
  for (let k = 0; k <= count; k++) disc(ctx, add(top, mul(down, (T * k) / count)), lw * 0.55);

  drawPelvis(ctx, bottom, hips, { down, side }, lw, T);
}

/** The pelvis centred on `c`, joined to each visible hip socket in `hips` (one or two points). */
function drawPelvis(
  ctx: CanvasRenderingContext2D,
  c: P,
  hips: P[],
  frameAxes: { down: P; side: P } | null,
  lw: number,
  torso: number,
): void {
  const across = hips.length === 2 ? sub(hips[0]!, hips[1]!) : { x: 0, y: 0 };
  const hipW = len(across);
  if (!fin(hipW)) return;
  let side: P;
  let down: P;
  if (frameAxes) ({ side, down } = frameAxes);
  else if (hipW > 1e-6) {
    side = mul(across, 1 / hipW);
    down = { x: -side.y, y: side.x };
    if (down.y < 0) down = mul(down, -1);
  } else {
    side = { x: 1, y: 0 };
    down = { x: 0, y: 1 };
  }
  const half = Math.max(hipW / 2, torso * 0.15, lw * 2);
  const rot = Math.atan2(side.y, side.x);
  // Lines out to each hip socket, so the thigh bones join the pelvis.
  for (const h of hips) line(ctx, c, h, lw * 0.8);
  // Two wings of the hip bone and the sacrum between them, with a hole in each wing.
  const wings = [1, -1].map((sign) => ({
    at: add(add(c, mul(side, half * 0.58 * sign)), mul(down, -half * 0.3)),
    tilt: rot + sign * 0.4,
  }));
  for (const w of wings) oval(ctx, w.at, half * 0.5, half * 0.36, w.tilt);
  oval(ctx, add(c, mul(down, half * 0.02)), half * 0.24, half * 0.4, rot);
  const prev = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = 'destination-out';
  for (const w of wings) oval(ctx, add(w.at, mul(down, half * 0.05)), half * 0.16, half * 0.11, w.tilt);
  ctx.globalCompositeOperation = prev;
}

function drawSkull(
  ctx: CanvasRenderingContext2D,
  count: number,
  pt: (i: number) => P | null,
  neckBase: P | null,
  shoulderW: number,
  lw: number,
  style: SkeletonStyle,
): void {
  const nose = pt(LM.nose);
  const le = pt(LM.leftEar);
  const re = pt(LM.rightEar);
  if (!nose && !(le && re)) return;
  const pts: P[] = [];
  for (const i of HEAD) {
    if (i >= count) continue;
    const p = pt(i);
    if (p) pts.push(p);
  }
  if (pts.length === 0) return;
  const raw = pts.reduce((acc, p) => add(acc, mul(p, 1 / pts.length)), { x: 0, y: 0 });
  if (!okP(raw)) return;

  // Size from the ears, then the eyes, then the shoulders, then the line width.
  const leye = pt(LM.leftEye);
  const reye = pt(LM.rightEye);
  let R = 0;
  if (le && re) R = len(sub(le, re)) * 0.62;
  if (R < lw * 3 && leye && reye) R = Math.max(R, len(sub(leye, reye)) * 1.15);
  if (R < lw * 3 && shoulderW > 0) R = Math.max(R, shoulderW * 0.3);
  R = Math.max(size(R), lw * 3);
  if (shoulderW > 0) R = Math.min(R, Math.max(shoulderW * 0.55, lw * 3));
  if (!fin(R)) return;
  // Keep the whole skull on the canvas when the head is at the very edge of the picture.
  const { width: cw, height: ch } = ctx.canvas;
  const clamp = (v: number, lo: number, hi: number) => (lo > hi ? v : Math.min(hi, Math.max(lo, v)));
  const centre = { x: clamp(raw.x, R, cw - R), y: clamp(raw.y, R * 1.15, ch - R * 1.1) };

  // Roll from the eyes (or ears); the face's up is perpendicular to that line.
  let rot = 0;
  const pairA = leye && reye ? [leye, reye] : le && re ? [le, re] : null;
  if (pairA) {
    const d = sub(pairA[0]!, pairA[1]!);
    // Left landmarks sit to the right of the image when the person faces the camera.
    const ang = d.x >= 0 ? Math.atan2(d.y, d.x) : Math.atan2(-d.y, -d.x);
    if (fin(ang) && Math.abs(ang) < Math.PI / 3) rot = ang;
  }
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  /** Skull-local point (x right, y down, in units of R) to canvas pixels. */
  const at = (x: number, y: number): P => ({
    x: centre.x + (x * cos - y * sin) * R,
    y: centre.y + (x * sin + y * cos) * R,
  });

  // Neck down to the shoulders.
  const chin = at(0, 0.95);
  if (neckBase) {
    line(ctx, chin, neckBase, lw * 0.7);
    const n = 3;
    for (let k = 1; k < n; k++) disc(ctx, add(chin, mul(sub(neckBase, chin), k / n)), lw * 0.5);
  }

  // Cranium and jaw.
  ctx.fillStyle = style.boneColor;
  oval(ctx, at(0, -0.22), R * 0.98, R * 0.92, rot);
  const jaw = [at(-0.62, 0.25), at(0.62, 0.25), at(0.55, 0.88), at(-0.55, 0.88)];
  if (jaw.every(okP)) {
    ctx.beginPath();
    ctx.moveTo(jaw[0]!.x, jaw[0]!.y);
    ctx.lineTo(jaw[1]!.x, jaw[1]!.y);
    const cr = at(0.55, 1.02);
    ctx.quadraticCurveTo(cr.x, cr.y, jaw[2]!.x, jaw[2]!.y);
    const bottom = at(0, 1.05);
    ctx.quadraticCurveTo(bottom.x, bottom.y, jaw[3]!.x, jaw[3]!.y);
    const cl = at(-0.55, 1.02);
    ctx.quadraticCurveTo(cl.x, cl.y, jaw[0]!.x, jaw[0]!.y);
    ctx.closePath();
    ctx.fill();
  }

  // Cut-outs: eye sockets, nose cavity, teeth gaps.
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = style.jointColor;
  ctx.strokeStyle = style.jointColor;
  oval(ctx, at(-0.37, -0.05), R * 0.25, R * 0.29, rot);
  oval(ctx, at(0.37, -0.05), R * 0.25, R * 0.29, rot);
  const nTop = at(0, 0.22);
  const nL = at(-0.12, 0.45);
  const nR = at(0.12, 0.45);
  if (okP(nTop) && okP(nL) && okP(nR)) {
    ctx.beginPath();
    ctx.moveTo(nTop.x, nTop.y);
    ctx.lineTo(nR.x, nR.y);
    ctx.lineTo(nL.x, nL.y);
    ctx.closePath();
    ctx.fill();
  }
  const gap = Math.max(R * 0.06, 1);
  line(ctx, at(-0.42, 0.7), at(0.42, 0.7), gap);
  for (let k = -2; k <= 2; k++) line(ctx, at(k * 0.17, 0.56), at(k * 0.17, 0.86), gap * 0.8);
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = style.boneColor;
  ctx.strokeStyle = style.boneColor;
}
