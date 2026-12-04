import { angleAt, bodyScale, distance } from '../geometry';
import { LM, type LandmarkName } from '../landmarks';
import type { MovementSpec } from '../spec/schema';
import type { Frame, Landmark } from '../types';

export type MetricValues = Record<string, number>;

const TORSO = [LM.leftShoulder, LM.rightShoulder, LM.leftHip, LM.rightHip] as const;

function visible(l: Landmark | undefined, minVisibility: number): l is Landmark {
  return l !== undefined && l.visibility >= minVisibility;
}

/**
 * Evaluate every metric of a spec for one frame.
 *
 * - `angle`: degrees, 3D unless the metric sets `plane: "xy"`.
 * - `distance`: 3D distance divided by `bodyScale(frame)`.
 * - `offset`: `points[0] - points[1]` along the axis, divided by `bodyScale(frame)`. With
 *   `facing: [front, back]` the value is multiplied by the sign of `front.x - back.x`, and is
 *   `NaN` when either facing landmark is below `minVisibility` or they are level in x.
 *
 * Landmarks are first scaled to true proportions with `frame.aspect` (x and z times width / height).
 *
 * A metric is `NaN` when any landmark it uses is missing or below `minVisibility`, when
 * the result is not finite, and, for `distance` and `offset`, when any torso landmark
 * used by `bodyScale` is below `minVisibility` or the torso length is zero.
 */
export function evaluateMetrics(
  spec: Pick<MovementSpec, 'metrics' | 'minVisibility'>,
  input: Frame,
): MetricValues {
  const frame = aspectCorrected(input);
  const out: MetricValues = {};
  let scale: number | undefined;
  const torsoScale = (): number => {
    if (scale === undefined) {
      const ok = TORSO.every((i) => visible(frame.landmarks[i], spec.minVisibility));
      const s = ok ? bodyScale(frame) : NaN;
      scale = Number.isFinite(s) && s > 0 ? s : NaN;
    }
    return scale;
  };

  for (const [name, metric] of Object.entries(spec.metrics)) {
    const pts = metric.points.map((n) => frame.landmarks[LM[n]]);
    if (!pts.every((p) => visible(p, spec.minVisibility))) {
      out[name] = NaN;
      continue;
    }
    let value: number;
    if (metric.kind === 'angle') {
      value = angleAt(pts[0]!, pts[1]!, pts[2]!, metric.plane ?? 'xyz');
    } else if (metric.kind === 'distance') {
      value = distance(pts[0]!, pts[1]!) / torsoScale();
    } else {
      value = (pts[0]![metric.axis] - pts[1]![metric.axis]) / torsoScale();
      if (metric.facing) value *= facingSign(frame, metric.facing, spec.minVisibility);
    }
    out[name] = Number.isFinite(value) ? value : NaN;
  }
  return out;
}

/** +1 or -1 by the sign of `front.x - back.x`, or NaN when unknown. */
function facingSign(frame: Frame, [front, back]: readonly [LandmarkName, LandmarkName], minVisibility: number): number {
  const f = frame.landmarks[LM[front]];
  const b = frame.landmarks[LM[back]];
  if (!visible(f, minVisibility) || !visible(b, minVisibility)) return NaN;
  const dx = f.x - b.x;
  return dx > 0 ? 1 : dx < 0 ? -1 : NaN;
}

/** Landmarks in units of the image height: x and z (fractions of the width) times width / height. */
function aspectCorrected(frame: Frame): Frame {
  const a = frame.aspect;
  if (a === undefined || a === 1 || !Number.isFinite(a) || a <= 0) return frame;
  return { ...frame, landmarks: frame.landmarks.map((l) => ({ ...l, x: l.x * a, z: l.z * a })) };
}
