import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LM } from '../landmarks';
import { parseMovementSpec } from '../spec/parse';
import { entryIntervals, type Interval } from '../spec/validate';
import type { MovementSpec } from '../spec/schema';
import { arbSpecJson } from '../testing/arbitraries';
import {
  angleFrame,
  cleanCycleFrames,
  nanFrame,
  valueFrames,
  witness,
  withNaNFrames,
} from '../testing/sequences';
import type { Frame } from '../types';
import { createEngine } from './engine';
import type { MarrowEvent } from './events';

const RUNS = { numRuns: 100 };

function mustParse(json: unknown): MovementSpec {
  const r = parseMovementSpec(json);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.spec;
}

const arbSpec: fc.Arbitrary<MovementSpec> = arbSpecJson.map(mustParse);

/** Two angle phases, hysteresis 8, minRepMs 600: the shape of the example spec. */
function elbowSpec(overrides: Record<string, unknown> = {}): MovementSpec {
  return mustParse({
    version: 1,
    id: 'unit',
    name: 'Unit',
    hysteresis: 8,
    minRepMs: 600,
    metrics: { m0: { kind: 'angle', points: ['leftShoulder', 'leftElbow', 'leftWrist'] } },
    phases: [
      { id: 'extended', metric: 'm0', min: 150, max: 180 },
      { id: 'bent', metric: 'm0', min: 30, max: 70 },
    ],
    ...overrides,
  });
}

function threePhaseSpec(): MovementSpec {
  return elbowSpec({
    minRepMs: 0,
    phases: [
      { id: 'a', metric: 'm0', min: 0, max: 40 },
      { id: 'b', metric: 'm0', min: 70, max: 110 },
      { id: 'c', metric: 'm0', min: 140, max: 180 },
    ],
  });
}

function run(spec: MovementSpec, frames: Frame[]): MarrowEvent[] {
  const engine = createEngine(spec);
  return frames.flatMap((f) => engine.push(f));
}

function ofType<T extends MarrowEvent['type']>(events: MarrowEvent[], type: T) {
  return events.filter((e): e is Extract<MarrowEvent, { type: T }> => e.type === type);
}

describe('engine phases (R6a)', () => {
  it('selects the containing phase on the first valid frame with from: null', () => {
    const engine = createEngine(elbowSpec());
    expect(engine.phase).toBeNull();
    const ev = engine.push(angleFrame(0, 165));
    expect(ev).toEqual([{ type: 'phase', t: 0, from: null, to: 'extended' }]);
    expect(engine.phase).toBe('extended');
  });

  it('stays unknown and silent while no phase contains the value, then selects with from: null', () => {
    const engine = createEngine(elbowSpec());
    expect(engine.push(angleFrame(0, 100))).toEqual([]);
    expect(engine.phase).toBeNull();
    expect(engine.push(angleFrame(33, 50))).toEqual([{ type: 'phase', t: 33, from: null, to: 'bent' }]);
  });

  it('uses the raw range (no hysteresis) for the first selection', () => {
    const engine = createEngine(elbowSpec());
    expect(engine.push(angleFrame(0, 31))).toEqual([{ type: 'phase', t: 0, from: null, to: 'bent' }]);
  });

  it('picks the first phase in array order when several contain the value', () => {
    const spec = elbowSpec({
      hysteresis: 0,
      phases: [
        { id: 'low', metric: 'm0', min: 0, max: 100 },
        { id: 'high', metric: 'm0', min: 90, max: 180 },
      ],
    });
    const engine = createEngine(spec);
    expect(engine.push(angleFrame(0, 95))[0]).toMatchObject({ to: 'low' });
  });

  it('keeps the phase inside the widened range and changes outside the shrunk target range', () => {
    const engine = createEngine(elbowSpec());
    engine.push(angleFrame(0, 165)); // extended [150,180], retention [142,188]
    expect(engine.push(angleFrame(10, 143))).toEqual([]);
    expect(engine.push(angleFrame(20, 100))).toEqual([]); // gap: keep last phase
    expect(engine.phase).toBe('extended');
    expect(engine.push(angleFrame(30, 69))).toEqual([]); // bent entry band is [38, 62]
    expect(engine.push(angleFrame(40, 62.5))).toEqual([]);
    expect(engine.push(angleFrame(50, 62))).toEqual([{ type: 'phase', t: 50, from: 'extended', to: 'bent' }]);
  });

  it('keeps the current phase when the value is inside its retention band and another entry band', () => {
    const spec = elbowSpec({
      hysteresis: 5,
      phases: [
        { id: 'a1', metric: 'm0', min: 0, max: 100 },
        { id: 'a2', metric: 'm0', min: 90, max: 180 },
      ],
    });
    const engine = createEngine(spec);
    engine.push(angleFrame(0, 50));
    // 97 is in a1's retention band [-5,105] and in a2's entry band [95,175]: retention wins.
    expect(engine.push(angleFrame(10, 97))).toEqual([]);
    expect(engine.phase).toBe('a1');
    expect(engine.push(angleFrame(20, 106))).toEqual([{ type: 'phase', t: 20, from: 'a1', to: 'a2' }]);
  });

  it('holds state and emits nothing on NaN', () => {
    const engine = createEngine(elbowSpec());
    expect(engine.push(nanFrame(0))).toEqual([]);
    expect(engine.phase).toBeNull();
    engine.push(angleFrame(10, 165));
    expect(engine.push(nanFrame(20))).toEqual([]);
    expect(engine.phase).toBe('extended');
  });

  it('emits at most one phase event per frame', () => {
    const spec = threePhaseSpec();
    const events = run(spec, valueFrames([20, 90, 160, 20, 90, 160, 20], [100]));
    const perFrame = new Map<number, number>();
    for (const e of ofType(events, 'phase')) perFrame.set(e.t, (perFrame.get(e.t) ?? 0) + 1);
    for (const count of perFrame.values()) expect(count).toBe(1);
  });

  it('uses normHysteresis for distance metrics', () => {
    const spec = mustParse({
      version: 1,
      id: 'norm',
      name: 'Norm',
      hysteresis: 50,
      normHysteresis: 0.1,
      metrics: { reach: { kind: 'distance', points: ['leftWrist', 'leftHip'] } },
      phases: [
        { id: 'near', metric: 'reach', min: 0.25, max: 0.75 },
        { id: 'far', metric: 'reach', min: 1.25, max: 1.75 },
      ],
    });
    const engine = createEngine(spec);
    // angleFrame has torso length 0.4, hip at (0.4, 0.6). Place the wrist at distance d * 0.4.
    const at = (t: number, d: number): Frame => {
      const f = angleFrame(t, 90);
      f.landmarks[15] = { x: 0.4, y: 0.6 - d * 0.4, z: 0, visibility: 1 };
      return f;
    };
    expect(engine.push(at(0, 0.5))).toEqual([{ type: 'phase', t: 0, from: null, to: 'near' }]);
    expect(engine.push(at(10, 0.84))).toEqual([]); // inside retention [0.15, 0.85]
    expect(engine.push(at(20, 1.3))).toEqual([]); // far entry band is [1.35, 1.65]
    expect(engine.push(at(30, 1.4))).toEqual([{ type: 'phase', t: 30, from: 'near', to: 'far' }]);
  });
});

describe('engine reps (R6b)', () => {
  it('emits a rep with count, duration and phase entries after a full cycle', () => {
    const spec = elbowSpec();
    const events = run(spec, [angleFrame(0, 165), angleFrame(700, 50), angleFrame(1400, 165)]);
    expect(events).toEqual([
      { type: 'phase', t: 0, from: null, to: 'extended' },
      { type: 'phase', t: 700, from: 'extended', to: 'bent' },
      { type: 'phase', t: 1400, from: 'bent', to: 'extended' },
      { type: 'rep', t: 1400, count: 1, durationMs: 1400, phaseEntries: { extended: 0, bent: 700 } },
    ]);
  });

  it('counts consecutive reps 1, 2, 3 and starts each cycle at the first phase', () => {
    const spec = elbowSpec();
    const frames = valueFrames([165, 50, 165, 50, 165, 50, 165], [700]);
    const reps = ofType(run(spec, frames), 'rep');
    expect(reps.map((r) => r.count)).toEqual([1, 2, 3]);
    expect(reps[1]).toMatchObject({ durationMs: 1400, phaseEntries: { extended: 1400, bent: 2100 } });
  });

  it('discards a cycle that is faster than minRepMs', () => {
    const spec = elbowSpec();
    const events = run(spec, [angleFrame(0, 165), angleFrame(100, 50), angleFrame(200, 165)]);
    expect(ofType(events, 'rep')).toEqual([]);
    // The next cycle starts at the return to the first phase and counts normally.
    const more = run(spec, valueFrames([165, 50, 165, 50, 165], [100, 100, 100, 500, 700]));
    expect(ofType(more, 'rep').map((r) => r.count)).toEqual([1]);
  });

  it('accepts a cycle of exactly minRepMs', () => {
    const spec = elbowSpec();
    const events = run(spec, [angleFrame(0, 165), angleFrame(300, 50), angleFrame(600, 165)]);
    expect(ofType(events, 'rep')).toHaveLength(1);
  });

  it('gives no rep when a phase is skipped', () => {
    const spec = threePhaseSpec();
    const events = run(spec, valueFrames([20, 160, 20, 160, 20], [100]));
    expect(ofType(events, 'rep')).toEqual([]);
  });

  it('gives no rep when the order is reversed', () => {
    const spec = threePhaseSpec();
    const events = run(spec, valueFrames([160, 90, 20, 90, 160, 90, 20], [100]));
    expect(ofType(events, 'rep')).toEqual([]);
  });

  it('discards a partial cycle that starts mid-array and then counts a full one', () => {
    const spec = threePhaseSpec();
    const events = run(spec, valueFrames([90, 160, 20, 90, 160, 20], [100]));
    expect(ofType(events, 'rep').map((r) => r.count)).toEqual([1]);
    expect(ofType(events, 'rep')[0]!.t).toBe(500);
  });

  it('restarts the cycle when the first phase is re-entered mid-cycle', () => {
    const spec = threePhaseSpec();
    const events = run(spec, valueFrames([20, 90, 20, 90, 160, 20], [100]));
    const reps = ofType(events, 'rep');
    expect(reps).toHaveLength(1);
    expect(reps[0]).toMatchObject({ durationMs: 300, phaseEntries: { a: 200, b: 300, c: 400 } });
  });

  it('reset clears state, count and phase', () => {
    const spec = elbowSpec();
    const engine = createEngine(spec);
    for (const f of valueFrames([165, 50, 165], [700])) engine.push(f);
    expect(engine.repCount).toBe(1);
    engine.reset();
    expect(engine.repCount).toBe(0);
    expect(engine.phase).toBeNull();
    expect(engine.push(angleFrame(0, 165))).toEqual([{ type: 'phase', t: 0, from: null, to: 'extended' }]);
  });
});

const arbDts = fc.array(fc.integer({ min: 10, max: 100 }), { minLength: 1, maxLength: 5 });
const arbNoise = fc.array(fc.double({ min: -1, max: 1, noNaN: true }), { minLength: 1, maxLength: 20 });

/** Random value sequence mixing arbitrary angles with transition witnesses. */
const arbMixed = arbSpec.chain((spec) =>
  fc.record({
    spec: fc.constant(spec),
    values: fc
      .array(
        fc.oneof(
          fc.integer({ min: 0, max: 180 }),
          fc.nat({ max: spec.phases.length - 1 }).map((k) => {
            const n = spec.phases.length;
            return witness(spec, k, (k - 1 + n) % n)?.value ?? 90;
          }),
        ),
        { minLength: 1, maxLength: 80 },
      ),
    dts: fc.array(fc.integer({ min: 1, max: 2000 }), { minLength: 1, maxLength: 8 }),
  }),
);

describe('engine properties', () => {
  it('P11 (rep monotonic): rep counts are 1, 2, 3, ... and the count never decreases', () => {
    fc.assert(
      fc.property(arbMixed, ({ spec, values, dts }) => {
        const engine = createEngine(spec);
        let prev = 0;
        let expected = 1;
        for (const f of valueFrames(values, dts)) {
          for (const e of engine.push(f)) {
            if (e.type === 'rep') expect(e.count).toBe(expected++);
          }
          expect(engine.repCount).toBeGreaterThanOrEqual(prev);
          prev = engine.repCount;
        }
        expect(prev).toBe(expected - 1);
      }),
      RUNS,
    );
  });

  it('P12 (phase order): phase events between reps visit every phase in array order', () => {
    fc.assert(
      fc.property(arbMixed, ({ spec, values, dts }) => {
        const ids = spec.phases.map((p) => p.id);
        const n = ids.length;
        const cycle = [...ids.slice(1), ids[0]!];
        let seen: string[] = [];
        let reps = 0;
        for (const e of run(spec, valueFrames(values, dts))) {
          if (e.type === 'phase') seen.push(e.to);
          if (e.type === 'rep') {
            reps += 1;
            if (reps === 1) expect(seen.slice(-(n + 1))).toEqual([ids[0], ...cycle]);
            else expect(seen.slice(-n)).toEqual(cycle);
            if (reps > 1 && spec.minRepMs === 0) expect(seen).toEqual(cycle);
            seen = [];
          }
        }
      }),
      RUNS,
    );
  });

  it('P12: a sequence that never visits some phase yields zero reps', () => {
    fc.assert(
      fc.property(arbSpec, fc.nat(), arbDts, arbNoise, (spec, skipRaw, dts, noise) => {
        const skip = skipRaw % spec.phases.length;
        const frames = cleanCycleFrames(spec, { cycles: 3, dts, noise, skip: [skip] });
        expect(ofType(run(spec, frames), 'rep')).toEqual([]);
      }),
      RUNS,
    );
  });

  it('P13 (sub-hysteresis noise): noise below the hysteresis causes no phase change and no rep', () => {
    fc.assert(
      fc.property(
        arbSpec,
        fc.nat(),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.array(fc.double({ min: -1, max: 1, noNaN: true }), { minLength: 1, maxLength: 60 }),
        arbDts,
        (spec, which, frac, noise, dts) => {
          const phase = spec.phases[which % spec.phases.length]!;
          const h = spec.hysteresis;
          // A small margin keeps the base off the exact boundary, where float error in the angle matters.
          const eps = 1e-6;
          const base = phase.min + h + eps + frac * (phase.max - phase.min - 2 * h - 2 * eps);
          const values = noise.map((u) => base + 0.99 * h * u);
          const events = run(spec, valueFrames(values, dts));
          expect(ofType(events, 'phase')).toHaveLength(1);
          expect(ofType(events, 'rep')).toHaveLength(0);
        },
      ),
      RUNS,
    );
  });

  it('P14 (full cycles): N clean cycles give exactly N reps at any frame rate and noise', () => {
    fc.assert(
      fc.property(arbSpec, fc.integer({ min: 1, max: 5 }), arbDts, arbNoise, (spec, cycles, dts, noise) => {
        const frames = cleanCycleFrames(spec, { cycles, dts, noise });
        const events = run(spec, frames);
        expect(ofType(events, 'rep')).toHaveLength(cycles);
        expect(ofType(events, 'rep').map((r) => r.count)).toEqual(Array.from({ length: cycles }, (_, i) => i + 1));
      }),
      RUNS,
    );
  });

  it('P14: the worked example witnesses use the near-side entry bands (bent [30, 62], extended [158, 180])', () => {
    const spec = elbowSpec();
    const w = witness(spec, 1, 0)!; // bent entered from extended, moving down
    const x = witness(spec, 0, 1)!; // extended entered from bent, moving up
    expect(w.value).toBeCloseTo(46, 9);
    expect(w.halfWidth).toBeCloseTo(16, 9);
    expect(x.value).toBeCloseTo(169, 9);
    expect(x.halfWidth).toBeCloseTo(11, 9);
  });

  it('P26 (near-side entry, review finding: fast movement skips a narrow entry band): a sample between max - h and max of the next phase up enters it, and the same for min to min + h going down', () => {
    fc.assert(
      fc.property(arbSpec, fc.nat(), fc.double({ min: 0.01, max: 0.99, noNaN: true }), (spec, pick, frac) => {
        const h = spec.hysteresis;
        fc.pre(h > 0);
        const sorted = [...spec.phases].sort((a, b) => a.min - b.min);
        const i = pick % (sorted.length - 1);
        const lower = sorted[i]!;
        const upper = sorted[i + 1]!;
        const mid = (p: { min: number; max: number }) => (p.min + p.max) / 2;

        const up = createEngine(spec);
        up.push(angleFrame(0, mid(lower)));
        expect(up.phase).toBe(lower.id);
        up.push(angleFrame(50, upper.max - frac * h));
        expect(up.phase).toBe(upper.id);

        const down = createEngine(spec);
        down.push(angleFrame(0, mid(upper)));
        expect(down.phase).toBe(upper.id);
        down.push(angleFrame(50, lower.min + frac * h));
        expect(down.phase).toBe(lower.id);
      }),
      RUNS,
    );
  });

  it('P26: a fast sweep 120, 140, 160, 175, 178 crosses into [155, 180] with hysteresis 8', () => {
    const spec = elbowSpec({
      minRepMs: 0,
      phases: [
        { id: 'low', metric: 'm0', min: 60, max: 120 },
        { id: 'high', metric: 'm0', min: 155, max: 180 },
      ],
    });
    const engine = createEngine(spec);
    const ev = [120, 140, 160, 175, 178, 150, 120, 90].flatMap((v, i) => engine.push(angleFrame(i * 67, v)));
    expect(ofType(ev, 'phase').map((e) => e.to)).toEqual(['low', 'high', 'low']);
    expect(ofType(ev, 'rep')).toHaveLength(1);
  });

  it('P24 (reachability, acceptance): clean cycles through the witnesses give N reps for every accepted spec', () => {
    fc.assert(
      fc.property(arbSpec, fc.integer({ min: 1, max: 4 }), arbDts, (spec, cycles, dts) => {
        const frames = cleanCycleFrames(spec, { cycles, dts, noise: [], noiseScale: 0 });
        expect(ofType(run(spec, frames), 'rep')).toHaveLength(cycles);
        // Every phase has a witness from every other phase.
        spec.phases.forEach((_, q) => {
          spec.phases.forEach((__, p) => {
            if (p !== q) expect(witness(spec, q, p)).not.toBeNull();
          });
        });
      }),
      RUNS,
    );
  });

  it('P16 (reset): after reset(), a sequence gives the same events as on a fresh engine', () => {
    fc.assert(
      fc.property(arbMixed, arbMixed, (a, b) => {
        // Use a's spec for both sequences.
        const spec = a.spec;
        const warm = createEngine(spec);
        for (const f of valueFrames(a.values, a.dts)) warm.push(f);
        warm.reset();
        const framesB = valueFrames(b.values, b.dts);
        const after = framesB.flatMap((f) => warm.push(f));
        expect(after).toEqual(run(spec, framesB));
        expect(warm.repCount).toBe(createRepCount(spec, framesB));
      }),
      RUNS,
    );
  });

  it('P17 (NaN neutrality): frames with NaN metrics do not change the rep count or phase events', () => {
    fc.assert(
      fc.property(
        arbSpec,
        fc.integer({ min: 1, max: 4 }),
        arbDts,
        arbNoise,
        fc.array(fc.nat(), { maxLength: 30 }),
        (spec, cycles, dts, noise, positions) => {
          const frames = cleanCycleFrames(spec, { cycles, dts, noise });
          const plain = run(spec, frames);
          const withNaN = run(spec, withNaNFrames(frames, positions));
          expect(ofType(withNaN, 'rep')).toHaveLength(ofType(plain, 'rep').length);
          // Other metrics of the spec may stay valid on these frames, so compare the rep cycle only.
          const cycle = (ev: MarrowEvent[]) => ev.filter((e) => e.type === 'phase' || e.type === 'rep');
          expect(cycle(withNaN)).toEqual(cycle(plain));
        },
      ),
      RUNS,
    );
  });
});

function createRepCount(spec: MovementSpec, frames: Frame[]): number {
  const e = createEngine(spec);
  for (const f of frames) e.push(f);
  return e.repCount;
}

/** Frame with the left elbow shifted so the offset (elbow - shoulder, x) in torso units is `d`. */
function offsetFrame(t: number, d: number, angle = 90): Frame {
  const f = angleFrame(t, angle);
  const shoulder = f.landmarks[LM.leftShoulder]!;
  f.landmarks[LM.leftElbow] = { ...f.landmarks[LM.leftElbow]!, x: shoulder.x + d * 0.4 };
  return f;
}

function holdSpec(overrides: Record<string, unknown> = {}): MovementSpec {
  return elbowSpec({
    minRepMs: 0,
    holds: [{ id: 'bent-hold', phase: 'bent', minMs: 1000, tickMs: 500 }],
    rom: [{ metric: 'm0', sampleOn: 'rep' }],
    ...overrides,
  });
}

function formSpec(rule: Record<string, unknown>, phases?: string[]): MovementSpec {
  return elbowSpec({
    minRepMs: 0,
    metrics: {
      m0: { kind: 'angle', points: ['leftShoulder', 'leftElbow', 'leftWrist'] },
      d: { kind: 'offset', points: ['leftElbow', 'leftShoulder'], axis: 'x' },
    },
    formRules: [{ id: 'r', metric: 'd', debounceMs: 300, message: 'msg', ...(phases ? { phases } : {}), ...rule }],
  });
}

describe('holds (R6c)', () => {
  it('discards a pending hold timer when the pose-loss gap expires', () => {
    const engine = createEngine(holdSpec({ holdGapMs: 500 }));
    expect(engine.push(angleFrame(0, 50)).filter((e) => e.type.startsWith('hold:'))).toEqual([]);
    expect(engine.push(angleFrame(10000, 50)).filter((e) => e.type.startsWith('hold:'))).toEqual([]);
    engine.push(angleFrame(10400, 50));
    engine.push(angleFrame(10800, 50));
    const ev = engine.push(angleFrame(11000, 50)).filter((e) => e.type.startsWith('hold:'));
    expect(ev).toEqual([{ type: 'hold:start', t: 10000, holdId: 'bent-hold' }]);
    const end = engine.push(angleFrame(11100, 170)).filter((e) => e.type === 'hold:end');
    expect(end).toEqual([{ type: 'hold:end', t: 11100, holdId: 'bent-hold', durationMs: 1100, reason: 'released' }]);
  });

  it('P-pending: a pending hold never starts across a gap longer than holdGapMs', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 999 }), fc.integer({ min: 1, max: 5000 }), (first, extra) => {
        const engine = createEngine(holdSpec({ holdGapMs: 500 }));
        engine.push(angleFrame(0, 50));
        const t = 500 + extra;
        const ev = engine.push(angleFrame(t, 50));
        expect(ev.some((e) => e.type.startsWith('hold:'))).toBe(false);
        const later = engine.push(angleFrame(t + Math.min(first, 999), 50));
        expect(later.some((e) => e.type === 'hold:start')).toBe(false);
      }),
      RUNS,
    );
  });

  it('ignores holds whose phase metric is NaN while another metric stays valid', () => {
    const spec = holdSpec({
      holdGapMs: 500,
      metrics: {
        m0: { kind: 'angle', points: ['leftShoulder', 'leftElbow', 'leftWrist'] },
        d: { kind: 'offset', points: ['leftElbow', 'leftShoulder'], axis: 'x' },
      },
    });
    const engine = createEngine(spec);
    const ev: MarrowEvent[] = [];
    ev.push(...engine.push(offsetFrame(0, 0.1, 50)));
    expect(engine.phase).toBe('bent');
    for (let t = 100; t <= 5000; t += 100) {
      const f = offsetFrame(t, 0.1, 50);
      f.landmarks[LM.leftWrist] = { ...f.landmarks[LM.leftWrist]!, visibility: 0 };
      ev.push(...engine.push(f));
    }
    expect(ev.filter((e) => e.type.startsWith('hold:'))).toEqual([]);
  });

  it('ends an active hold as lost-pose when only the phase metric is hidden', () => {
    const spec = holdSpec({
      holdGapMs: 500,
      metrics: {
        m0: { kind: 'angle', points: ['leftShoulder', 'leftElbow', 'leftWrist'] },
        d: { kind: 'offset', points: ['leftElbow', 'leftShoulder'], axis: 'x' },
      },
    });
    const engine = createEngine(spec);
    for (let t = 0; t <= 1000; t += 100) engine.push(offsetFrame(t, 0.1, 50));
    const hidden = offsetFrame(2000, 0.1, 50);
    hidden.landmarks[LM.leftWrist] = { ...hidden.landmarks[LM.leftWrist]!, visibility: 0 };
    const ev = engine.push(hidden).filter((e) => e.type.startsWith('hold:'));
    expect(ev).toEqual([{ type: 'hold:end', t: 2000, holdId: 'bent-hold', durationMs: 1000, reason: 'lost-pose' }]);
  });

  it('starts after minMs with the condition start time, ticks every tickMs, ends released', () => {
    const engine = createEngine(holdSpec());
    const ev: MarrowEvent[] = [];
    for (let t = 0; t <= 2000; t += 100) ev.push(...engine.push(angleFrame(t, 50)));
    ev.push(...engine.push(angleFrame(2100, 165)));
    expect(ev.filter((e) => e.type.startsWith('hold:'))).toEqual([
      { type: 'hold:start', t: 0, holdId: 'bent-hold' },
      { type: 'hold:tick', t: 1500, holdId: 'bent-hold', elapsedMs: 1500 },
      { type: 'hold:tick', t: 2000, holdId: 'bent-hold', elapsedMs: 2000 },
      { type: 'hold:end', t: 2100, holdId: 'bent-hold', durationMs: 2100, reason: 'released' },
    ]);
  });

  it('emits nothing when the condition lasts less than minMs', () => {
    const engine = createEngine(holdSpec());
    const ev = [0, 300, 600, 900].flatMap((t) => engine.push(angleFrame(t, 50)));
    ev.push(...engine.push(angleFrame(950, 165)));
    expect(ev.some((e) => e.type.startsWith('hold:'))).toBe(false);
  });

  it('ends with lost-pose when the next push comes after a gap, once', () => {
    const engine = createEngine(holdSpec());
    for (let t = 0; t <= 1200; t += 100) engine.push(angleFrame(t, 50));
    const ev = engine.push(angleFrame(2000, 50));
    expect(ev[0]).toEqual({ type: 'hold:end', t: 2000, holdId: 'bent-hold', durationMs: 1200, reason: 'lost-pose' });
    expect(ev.filter((e) => e.type === 'hold:end')).toHaveLength(1);
  });

  it('ends with lost-pose on a NaN push after the gap', () => {
    const engine = createEngine(holdSpec());
    for (let t = 0; t <= 1200; t += 100) engine.push(angleFrame(t, 50));
    expect(engine.push(nanFrame(1500))).toEqual([]);
    const ev = engine.push(nanFrame(1800));
    expect(ev).toEqual([{ type: 'hold:end', t: 1800, holdId: 'bent-hold', durationMs: 1200, reason: 'lost-pose' }]);
  });

  it('restarts the hold timer after a lost-pose end when the phase is unchanged', () => {
    const engine = createEngine(holdSpec());
    for (let t = 0; t <= 1200; t += 100) engine.push(angleFrame(t, 50));
    engine.push(angleFrame(3000, 50));
    const ev = [3500, 4000, 4100].flatMap((t) => engine.push(angleFrame(t, 50)));
    expect(ev).toEqual([{ type: 'hold:start', t: 3000, holdId: 'bent-hold' }]);
  });
});

describe('advance (R6f)', () => {
  function active(): { engine: ReturnType<typeof createEngine>; last: number } {
    const engine = createEngine(holdSpec());
    for (let t = 0; t <= 1200; t += 100) engine.push(angleFrame(t, 50));
    return { engine, last: 1200 };
  }

  it('ends an active hold only when the gap exceeds holdGapMs', () => {
    const { engine, last } = active();
    expect(engine.advance(last + 500)).toEqual([]);
    expect(engine.advance(last + 501)).toEqual([
      { type: 'hold:end', t: last + 501, holdId: 'bent-hold', durationMs: 1200, reason: 'lost-pose' },
    ]);
    expect(engine.advance(last + 900)).toEqual([]);
  });

  it('ignores t not newer than the latest seen t', () => {
    const { engine, last } = active();
    expect(engine.advance(last)).toEqual([]);
    expect(engine.advance(last - 100)).toEqual([]);
  });

  it('does not change phase, reps or partial cycle', () => {
    const { engine } = active();
    engine.advance(5000);
    expect(engine.phase).toBe('bent');
    expect(engine.repCount).toBe(0);
    const ev = engine.push(angleFrame(5100, 165));
    expect(ev.find((e) => e.type === 'rep')).toBeUndefined();
    const ev2 = [5200, 5300].flatMap((t) => engine.push(angleFrame(t, 50)));
    expect(ev2.some((e) => e.type === 'phase')).toBe(true);
  });

  it('emits nothing without an active hold', () => {
    const engine = createEngine(holdSpec());
    engine.push(angleFrame(0, 50));
    expect(engine.advance(5000)).toEqual([]);
  });

  it('triggers a hold:end rom sample through advance', () => {
    const engine = createEngine(holdSpec({ rom: [{ metric: 'm0', sampleOn: 'hold:end' }] }));
    for (let t = 0; t <= 1200; t += 100) engine.push(angleFrame(t, t === 600 ? 40 : 50));
    const ev = engine.advance(3000);
    expect(ev.map((e) => e.type)).toEqual(['hold:end', 'rom:sample']);
    const rom = ev[1] as Extract<MarrowEvent, { type: 'rom:sample' }>;
    expect(rom.t).toBe(3000);
    expect(rom.min).toBeCloseTo(40, 6);
    expect(rom.max).toBeCloseTo(50, 6);
    expect(rom.trigger).toBe('hold:end');
  });

  it('P23 (pose-loss timeout): advance ends the hold once and a later push adds no duplicate', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1000, max: 3000 }),
        fc.integer({ min: 1, max: 5000 }),
        fc.integer({ min: 20, max: 200 }),
        (holdMs, extra, dt) => {
          const spec = holdSpec();
          const engine = createEngine(spec);
          let last = 0;
          for (let t = 0; ; t += dt) {
            engine.push(angleFrame(t, 50));
            last = t;
            if (t >= holdMs) break;
          }
          const t = last + spec.holdGapMs + extra;
          const ev = engine.advance(t);
          expect(ev.filter((e) => e.type === 'hold:end')).toEqual([
            { type: 'hold:end', t, holdId: 'bent-hold', durationMs: last, reason: 'lost-pose' },
          ]);
          const later = engine.push(angleFrame(t, 50));
          expect(later.filter((e) => e.type === 'hold:end')).toEqual([]);
        },
      ),
      RUNS,
    );
  });

  it('P18 (hold bounds): durations reach minMs, ticks are tickMs apart, starts pair with at most one end', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.constantFrom(50, 165, NaN), fc.integer({ min: 1, max: 700 })), { minLength: 1, maxLength: 60 }),
        (steps) => {
          const spec = holdSpec();
          const engine = createEngine(spec);
          let t = 0;
          const ev: MarrowEvent[] = [];
          for (const [v, dt] of steps) {
            t += dt;
            ev.push(...engine.push(Number.isNaN(v) ? nanFrame(t) : angleFrame(t, v)));
          }
          const hold = spec.holds![0]!;
          let open = false;
          let lastTick: number | null = null;
          for (const e of ev) {
            if (e.type === 'hold:start') {
              expect(open).toBe(false);
              open = true;
              lastTick = null;
            } else if (e.type === 'hold:tick') {
              expect(open).toBe(true);
              if (lastTick !== null) expect(e.t - lastTick).toBeGreaterThanOrEqual(hold.tickMs);
              lastTick = e.t;
            } else if (e.type === 'hold:end') {
              expect(open).toBe(true);
              expect(e.durationMs).toBeGreaterThanOrEqual(hold.minMs);
              open = false;
            }
          }
        },
      ),
      RUNS,
    );
  });
});

describe('form warnings (R6d)', () => {
  it('warns in an applicable phase', () => {
    const engine = createEngine(formSpec({ max: 0.25 }, ['bent']));
    const ev = [0, 100, 200, 300, 400].flatMap((t) => engine.push(offsetFrame(t, 0.4, 50)));
    expect(ev.filter((e) => e.type === 'form:warning')).toHaveLength(1);
  });

  it('counts the debounce from the first violating frame and reports the value', () => {
    const engine = createEngine(formSpec({ max: 0.25 }));
    const ev = [0, 100, 200, 300, 400, 500].flatMap((t) => engine.push(offsetFrame(t, 0.4)));
    const w = ev.filter((e) => e.type === 'form:warning');
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ t: 300, ruleId: 'r', message: 'msg' });
    expect((w[0] as Extract<MarrowEvent, { type: 'form:warning' }>).value).toBeCloseTo(0.4, 6);
  });

  it('ignores violations outside the rule phases', () => {
    const engine = createEngine(formSpec({ max: 0.25 }, ['bent']));
    const ev = [0, 100, 200, 300, 400].flatMap((t) => engine.push(offsetFrame(t, 0.4)));
    expect(ev.some((e) => e.type === 'form:warning')).toBe(false);
  });

  it('handles min bounds', () => {
    const engine = createEngine(formSpec({ min: 0.1 }));
    const ev = [0, 200, 400].flatMap((t) => engine.push(offsetFrame(t, -0.2)));
    expect(ev.filter((e) => e.type === 'form:warning')).toHaveLength(1);
  });

  it('does not clear the latch inside the hysteresis margin, and NaN neither raises nor clears', () => {
    const engine = createEngine(formSpec({ max: 0.25 }));
    const ev: MarrowEvent[] = [];
    for (const t of [0, 400]) ev.push(...engine.push(offsetFrame(t, 0.4)));
    // 0.22 is within bounds but inside the 0.05 margin: still latched.
    for (const t of [500, 600]) engine.push(offsetFrame(t, 0.22));
    const hidden = offsetFrame(650, 0);
    hidden.landmarks[LM.leftElbow] = { ...hidden.landmarks[LM.leftElbow]!, visibility: 0 };
    engine.push(hidden);
    for (const t of [700, 1200]) ev.push(...engine.push(offsetFrame(t, 0.4)));
    expect(ev.filter((e) => e.type === 'form:warning')).toHaveLength(1);
  });

  it('P19 (form debounce): short violations never warn, a long one warns exactly once', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 20, max: 300 }),
        fc.double({ min: 0.3, max: 1, noNaN: true }),
        (frames, dt, d) => {
          const spec = formSpec({ max: 0.25 });
          const rule = spec.formRules![0]!;
          const engine = createEngine(spec);
          const ev: MarrowEvent[] = [];
          for (let i = 0; i < frames; i++) ev.push(...engine.push(offsetFrame(i * dt, d)));
          ev.push(...engine.push(offsetFrame(frames * dt, 0)));
          const span = (frames - 1) * dt;
          const warnings = ev.filter((e) => e.type === 'form:warning').length;
          expect(warnings).toBe(span >= rule.debounceMs ? 1 : 0);
        },
      ),
      RUNS,
    );
  });

  /** Frame where the rule metric `d` is NaN (a hip is hidden, so the torso scale is unknown) but `m0` stays valid. */
  function ruleNaN(t: number): Frame {
    const f = offsetFrame(t, 0.4);
    f.landmarks[LM.leftHip] = { ...f.landmarks[LM.leftHip]!, visibility: 0 };
    return f;
  }
  /** Frame where every metric is NaN (the elbow is hidden). */
  function allNaN(t: number): Frame {
    const f = offsetFrame(t, 0.4);
    f.landmarks[LM.leftElbow] = { ...f.landmarks[LM.leftElbow]!, visibility: 0 };
    return f;
  }

  it('restarts the debounce after a frame where only the rule metric is invalid', () => {
    const engine = createEngine(formSpec({ max: 0.25 }));
    const ev: MarrowEvent[] = [];
    for (const t of [0, 100, 200]) ev.push(...engine.push(offsetFrame(t, 0.4)));
    ev.push(...engine.push(ruleNaN(250)));
    for (const t of [300, 400, 500]) ev.push(...engine.push(offsetFrame(t, 0.4)));
    expect(ev.some((e) => e.type === 'form:warning')).toBe(false);
    const w = engine.push(offsetFrame(600, 0.4)).filter((e) => e.type === 'form:warning');
    expect(w).toMatchObject([{ t: 600, ruleId: 'r' }]);
  });

  it('restarts the debounce after a frame where every metric is invalid', () => {
    const engine = createEngine(formSpec({ max: 0.25 }));
    const ev: MarrowEvent[] = [];
    for (const t of [0, 100, 200]) ev.push(...engine.push(offsetFrame(t, 0.4)));
    ev.push(...engine.push(allNaN(250)));
    for (const t of [300, 400, 500]) ev.push(...engine.push(offsetFrame(t, 0.4)));
    expect(ev.some((e) => e.type === 'form:warning')).toBe(false);
    expect(engine.push(offsetFrame(600, 0.4)).filter((e) => e.type === 'form:warning')).toHaveLength(1);
  });

  it('restarts the debounce after a pose-loss gap shorter than holdGapMs (review finding: debounce across pose loss)', () => {
    // The Steady single-leg stance case: holdGapMs 1000, debounce 300, sway past the limit before and after.
    const engine = createEngine(formSpec({ max: 0.25 }));
    const ev: MarrowEvent[] = [];
    ev.push(...engine.push(offsetFrame(1000, 0.4)));
    for (const t of [1100, 1400, 1700]) ev.push(...engine.advance(t));
    ev.push(...engine.push(offsetFrame(1800, 0.4)));
    expect(ev.some((e) => e.type === 'form:warning')).toBe(false);
    expect(engine.push(offsetFrame(2100, 0.4)).filter((e) => e.type === 'form:warning')).toHaveLength(1);
  });

  it('restarts the debounce when frames resume after more than holdGapMs without any frame or advance', () => {
    const engine = createEngine(formSpec({ max: 0.25 }));
    const ev = [0, 100, 2000].flatMap((t) => engine.push(offsetFrame(t, 0.4)));
    expect(ev.some((e) => e.type === 'form:warning')).toBe(false);
  });

  it('P19b (form debounce across invalid frames and pose loss): a warning needs an unbroken run of valid violating frames', () => {
    type Kind = 'viol' | 'ok' | 'ruleNaN' | 'allNaN' | 'lost' | 'gap';
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(fc.constantFrom<Kind>('viol', 'viol', 'viol', 'ok', 'ruleNaN', 'allNaN', 'lost', 'gap'), fc.integer({ min: 1, max: 250 })),
          { maxLength: 60 },
        ),
        (steps) => {
          const spec = formSpec({ max: 0.25 });
          const debounce = spec.formRules![0]!.debounceMs;
          const engine = createEngine(spec);
          let t = 0;
          let lastFrameT = -Infinity;
          // Model: the run restarts on any frame that is not a valid violation, on any pose-lost notice
          // (advance), and when a frame follows the previous one by more than holdGapMs. A compliant
          // frame clears the latch.
          let runStart: number | null = null;
          let latched = false;
          const expected: number[] = [];
          const actual: number[] = [];
          for (const [k, dt] of steps) {
            t += k === 'gap' ? spec.holdGapMs + dt : dt;
            if (k === 'lost') {
              for (const e of engine.advance(t)) if (e.type === 'form:warning') actual.push(e.t);
              runStart = null;
              continue;
            }
            const kind = k === 'gap' ? 'viol' : k;
            if (t - lastFrameT > spec.holdGapMs) runStart = null;
            lastFrameT = t;
            const f = kind === 'viol' ? offsetFrame(t, 0.4) : kind === 'ok' ? offsetFrame(t, 0) : kind === 'ruleNaN' ? ruleNaN(t) : allNaN(t);
            for (const e of engine.push(f)) if (e.type === 'form:warning') actual.push(e.t);
            if (kind === 'viol') {
              if (latched) continue;
              runStart ??= t;
              if (t - runStart >= debounce) {
                expected.push(t);
                latched = true;
                runStart = null;
              }
            } else {
              runStart = null;
              if (kind === 'ok') latched = false;
            }
          }
          expect(actual).toEqual(expected);
        },
      ),
      RUNS,
    );
  });

  /** Frame with elbow angle `angle` and a right-wrist offset (wrist - shoulder, x) of `d` torso units; d does not touch m0. */
  function scopedFrame(t: number, angle: number, d: number): Frame {
    const f = angleFrame(t, angle);
    const shoulder = f.landmarks[LM.rightShoulder]!;
    f.landmarks[LM.rightWrist] = { x: shoulder.x + d * 0.4, y: 0.4, z: 0, visibility: 1 };
    return f;
  }
  function scopedSpec(): MovementSpec {
    return elbowSpec({
      minRepMs: 0,
      metrics: {
        m0: { kind: 'angle', points: ['leftShoulder', 'leftElbow', 'leftWrist'] },
        r: { kind: 'offset', points: ['rightWrist', 'rightShoulder'], axis: 'x' },
      },
      formRules: [{ id: 'r', metric: 'r', max: 0.25, phases: ['bent'], debounceMs: 300, message: 'msg' }],
    });
  }

  it('ignores a phase-scoped rule while the phase is kept but its metric has left the retention band (review finding: rules fire between phases)', () => {
    const engine = createEngine(scopedSpec());
    const ev: MarrowEvent[] = [];
    ev.push(...engine.push(scopedFrame(0, 50, 0))); // bent; retention band [22, 78]
    for (let t = 100; t <= 1500; t += 100) ev.push(...engine.push(scopedFrame(t, 110, 1)));
    expect(engine.phase).toBe('bent');
    expect(ev.some((e) => e.type === 'form:warning')).toBe(false);
  });

  it('P25 (phase-scoped rules): a rule with phases only counts frames where the phase is current and its metric is inside the phase retention band', () => {
    const arbAngle = fc.oneof(fc.integer({ min: 0, max: 180 }), fc.constant(50), fc.integer({ min: 79, max: 141 }));
    fc.assert(
      fc.property(fc.array(fc.tuple(arbAngle, fc.integer({ min: 10, max: 150 })), { minLength: 1, maxLength: 80 }), (steps) => {
        const spec = scopedSpec();
        const bent = spec.phases[1]!;
        const h = spec.hysteresis;
        const engine = createEngine(spec);
        let t = 0;
        let runStart: number | null = null;
        let latched = false;
        const expected: number[] = [];
        const actual: number[] = [];
        for (const [angle, dt] of steps) {
          t += dt;
          for (const e of engine.push(scopedFrame(t, angle, 1))) if (e.type === 'form:warning') actual.push(e.t);
          // The metric is always violated, so the latch never clears.
          const applicable = engine.phase === 'bent' && angle >= bent.min - h + 1e-6 && angle <= bent.max + h - 1e-6;
          const edge = engine.phase === 'bent' && (Math.abs(angle - (bent.min - h)) < 1e-6 || Math.abs(angle - (bent.max + h)) < 1e-6);
          fc.pre(!edge);
          if (latched) continue;
          if (!applicable) {
            runStart = null;
            continue;
          }
          runStart ??= t;
          if (t - runStart >= 300) {
            expected.push(t);
            latched = true;
          }
        }
        expect(actual).toEqual(expected);
      }),
      RUNS,
    );
  });

  it('P22 (form rearm): a compliant value inside the margin re-arms the rule, for any metric kind', () => {
    const kinds = fc.constantFrom('offset', 'angle');
    fc.assert(
      fc.property(kinds, fc.boolean(), fc.double({ min: 0.001, max: 0.5, noNaN: true }), (kind, useMax, over) => {
        const isAngle = kind === 'angle';
        const h = isAngle ? 8 : 0.05;
        const unit = isAngle ? 10 : 0.2;
        const bound = isAngle ? 90 : 0.2;
        const bad = (useMax ? bound + over * unit * 4 : bound - over * unit * 4) * 1;
        const good = useMax ? bound - h - 0.01 * unit : bound + h + 0.01 * unit;
        const bounds = useMax ? { max: bound } : { min: bound };
        const spec = isAngle
          ? elbowSpec({
              minRepMs: 0,
              formRules: [{ id: 'r', metric: 'm0', debounceMs: 300, message: 'msg', ...bounds }],
            })
          : formSpec(bounds);
        const frame = (t: number, v: number) => (isAngle ? angleFrame(t, v) : offsetFrame(t, v));
        const engine = createEngine(spec);
        const ev: MarrowEvent[] = [];
        for (const t of [0, 300]) ev.push(...engine.push(frame(t, bad)));
        ev.push(...engine.push(frame(400, good)));
        for (const t of [500, 800]) ev.push(...engine.push(frame(t, bad)));
        expect(ev.filter((e) => e.type === 'form:warning')).toHaveLength(2);
      }),
      RUNS,
    );
  });
});

describe('rom sampling (R6e)', () => {
  it('samples min and max since the previous trigger on rep and ignores NaN', () => {
    const spec = holdSpec({ holds: undefined });
    const engine = createEngine(spec);
    const frames = [
      angleFrame(0, 170),
      angleFrame(100, 50),
      nanFrame(200),
      angleFrame(300, 45),
      angleFrame(400, 165),
      angleFrame(500, 50),
      angleFrame(600, 165),
    ];
    const roms = frames.flatMap((f) => engine.push(f)).filter((e) => e.type === 'rom:sample') as Extract<
      MarrowEvent,
      { type: 'rom:sample' }
    >[];
    expect(roms).toHaveLength(2);
    expect(roms[0]).toMatchObject({ t: 400, metric: 'm0', trigger: 'rep' });
    expect(roms[0]!.min).toBeCloseTo(45, 6);
    expect(roms[0]!.max).toBeCloseTo(170, 6);
    expect(roms[1]!.min).toBeCloseTo(50, 6);
    expect(roms[1]!.max).toBeCloseTo(165, 6);
  });

  it('samples on phase entry', () => {
    const engine = createEngine(holdSpec({ rom: [{ metric: 'm0', sampleOn: 'phase:bent' }] }));
    const ev = [angleFrame(0, 170), angleFrame(100, 50)].flatMap((f) => engine.push(f));
    expect(ev.map((e) => e.type)).toEqual(['phase', 'phase', 'rom:sample']);
  });

  it('reset clears extremes, holds and latches', () => {
    const spec = holdSpec();
    const engine = createEngine(spec);
    const frames = [angleFrame(0, 170), angleFrame(700, 50), angleFrame(1200, 50), angleFrame(1500, 50), angleFrame(1800, 50), angleFrame(2000, 170), angleFrame(2100, 50), angleFrame(2800, 170)];
    const first = frames.flatMap((f) => engine.push(f));
    engine.reset();
    const second = frames.flatMap((f) => engine.push(f));
    expect(second).toEqual(first);
    expect(first.some((e) => e.type === 'hold:start')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Property sweep additions (marrow-core spec, R5.8 / R6a.3 / R6d.6). These widen the generators
// beyond the disjoint specs of arbSpecJson, so the shadowing paths of entryIntervals are exercised.
// ---------------------------------------------------------------------------------------------

/** Offset metric on the y axis whose value is exactly `wrist.y - nose.y` (torso length is exactly 1). */
const EXACT_METRIC: MovementSpec['metrics'][string] = { kind: 'offset', points: ['leftWrist', 'nose'], axis: 'y' };

/** A frame whose EXACT_METRIC value is exactly `v` (no float error), so band edges are tested exactly. */
function exactFrame(t: number, v: number): Frame {
  const landmarks = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
  landmarks[LM.nose] = { x: 0.5, y: 0, z: 0, visibility: 1 };
  landmarks[LM.leftShoulder] = { x: 0.4, y: 0, z: 0, visibility: 1 };
  landmarks[LM.rightShoulder] = { x: 0.6, y: 0, z: 0, visibility: 1 };
  landmarks[LM.leftHip] = { x: 0.4, y: 1, z: 0, visibility: 1 };
  landmarks[LM.rightHip] = { x: 0.6, y: 1, z: 0, visibility: 1 };
  landmarks[LM.leftWrist] = { x: 0.5, y: v, z: 0, visibility: 1 };
  return { t, landmarks };
}

type Band = { min: number; max: number };

/** Unvalidated single-metric spec (engine and entryIntervals do not need validation). */
function exactSpec(bands: Band[], h: number): MovementSpec {
  return {
    version: 1,
    id: 'exact',
    name: 'Exact',
    minVisibility: 0.5,
    hysteresis: 5,
    normHysteresis: h,
    minRepMs: 0,
    holdGapMs: 500,
    metrics: { m: EXACT_METRIC },
    phases: bands.map((b, i) => ({ id: `q${i}`, metric: 'm', ...b })),
  };
}

const quarter = (lo: number, hi: number) => fc.integer({ min: lo * 4, max: hi * 4 }).map((k) => k / 4);
const arbBand: fc.Arbitrary<Band> = fc
  .tuple(quarter(-2, 2), quarter(0, 2))
  .map(([min, w]) => ({ min, max: min + w }));

function inInterval(i: Interval, v: number): boolean {
  return (i.loOpen ? v > i.lo : v >= i.lo) && (i.hiOpen ? v < i.hi : v <= i.hi);
}

describe('property sweep: entryIntervals agrees with step()', () => {
  // Property 26 / Property 24 (R5.8, R6a.3): for every phase i the engine is in and every value v,
  // step() moves to phase j exactly when v is in entryIntervals(spec, j, i), and at most one j qualifies.
  it('P24/P26 (entry model): step() enters j from i iff the value is in entryIntervals(spec, j, i), for overlapping specs', () => {
    const arb = fc
      .record({
        bands: fc.array(arbBand, { minLength: 2, maxLength: 4 }),
        h: quarter(0, 1),
      })
      .chain(({ bands, h }) => {
        const edges = bands.flatMap((b) => [b.min, b.max, b.min - h, b.max + h, b.min + h, b.max - h]);
        const arbV = fc.oneof(
          quarter(-4, 5),
          fc.constantFrom(...edges),
          fc.tuple(fc.constantFrom(...edges), fc.constantFrom(-1e-9, 1e-9)).map(([e, d]) => e + d),
        );
        return fc.record({
          bands: fc.constant(bands),
          h: fc.constant(h),
          values: fc.array(arbV, { minLength: 1, maxLength: 60 }),
        });
      });
    fc.assert(
      fc.property(arb, ({ bands, h, values }) => {
        const spec = exactSpec(bands, h);
        const engine = createEngine(spec);
        const idx = (id: string | null) => (id === null ? null : spec.phases.findIndex((p) => p.id === id));
        values.forEach((v, n) => {
          const before = idx(engine.phase);
          let predicted: number | null;
          if (before === null) {
            const k = spec.phases.findIndex((p) => v >= p.min && v <= p.max);
            predicted = k === -1 ? null : k;
          } else {
            const p = spec.phases[before]!;
            if (v >= p.min - h && v <= p.max + h) predicted = before;
            else {
              const hits = spec.phases
                .map((_, j) => j)
                .filter((j) => j !== before && entryIntervals(spec, j, before).some((i) => inInterval(i, v)));
              expect(hits.length).toBeLessThanOrEqual(1);
              predicted = hits[0] ?? before;
            }
          }
          engine.push(exactFrame(n * 33, v));
          expect(idx(engine.phase)).toBe(predicted);
        });
      }),
      { numRuns: 500 },
    );
  });
});

/** Overlapping single-angle-metric specs, integer bounds, accepted by the schema. */
const arbOverlapSpec: fc.Arbitrary<MovementSpec> = fc
  .record({
    bands: fc.array(
      fc.tuple(fc.integer({ min: 0, max: 170 }), fc.integer({ min: 10, max: 120 })).map(([min, w]) => ({ min, max: Math.min(180, min + w) })),
      { minLength: 2, maxLength: 4 },
    ),
    h: fc.integer({ min: 0, max: 5 }),
    minRepMs: fc.integer({ min: 0, max: 300 }),
  })
  .map(({ bands, h, minRepMs }) =>
    parseMovementSpec({
      version: 1,
      id: 'overlap',
      name: 'Overlap',
      hysteresis: h,
      minRepMs,
      metrics: { m0: { kind: 'angle', points: ['leftShoulder', 'leftElbow', 'leftWrist'] } },
      phases: bands.map((b, i) => ({ id: `p${i}`, metric: 'm0', ...b })),
    }),
  )
  .filter((r): r is { ok: true; spec: MovementSpec } => r.ok)
  .map((r) => r.spec);

describe('property sweep: overlapping accepted specs', () => {
  // Property 24 (R5.8): every accepted spec, including overlapping and shadowed ones, is cycled by its witnesses.
  it('P24 (reachability, acceptance, overlapping specs): N witness cycles give N reps', () => {
    fc.assert(
      fc.property(arbOverlapSpec, fc.integer({ min: 1, max: 3 }), arbDts, (spec, cycles, dts) => {
        const frames = cleanCycleFrames(spec, { cycles, dts, noise: [], noiseScale: 0 });
        expect(ofType(run(spec, frames), 'rep')).toHaveLength(cycles);
      }),
      RUNS,
    );
  });

  // Property 14 (R6b.1, R10): witness cycles with noise below min(h, m) still give N reps on overlapping specs.
  it('P14 (full cycles, overlapping specs): N noisy witness cycles give N reps', () => {
    fc.assert(
      fc.property(arbOverlapSpec, fc.integer({ min: 1, max: 3 }), arbDts, arbNoise, (spec, cycles, dts, noise) => {
        const frames = cleanCycleFrames(spec, { cycles, dts, noise });
        expect(ofType(run(spec, frames), 'rep')).toHaveLength(cycles);
      }),
      RUNS,
    );
  });

  // Property 13 (R6a.2): once in phase Q (entered by a transition, not only by first selection), noise below
  // h around a base at least h inside Q never changes phase, also with near-side entry bands of overlapping phases.
  it('P13 (sub-hysteresis noise, entered by transition, overlapping specs): no phase event after entering Q', () => {
    fc.assert(
      fc.property(
        arbOverlapSpec,
        fc.integer({ min: 0, max: 180 }),
        fc.nat(),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.array(fc.double({ min: -1, max: 1, noNaN: true }), { minLength: 1, maxLength: 60 }),
        (spec, start, which, frac, noise) => {
          const h = spec.hysteresis;
          const qi = which % spec.phases.length;
          const q = spec.phases[qi]!;
          const engine = createEngine(spec);
          engine.push(angleFrame(0, start));
          const cur = engine.phase === null ? -1 : spec.phases.findIndex((p) => p.id === engine.phase);
          fc.pre(cur !== -1);
          if (cur !== qi) {
            const w = witness(spec, qi, cur)!;
            fc.pre(w.halfWidth > 1e-6);
            engine.push(angleFrame(10, w.value));
          }
          expect(engine.phase).toBe(q.id);
          const eps = 1e-6;
          const base = q.min + h + eps + frac * (q.max - q.min - 2 * h - 2 * eps);
          const ev = noise.flatMap((u, i) => engine.push(angleFrame(20 + i * 33, base + 0.99 * h * u)));
          expect(ofType(ev, 'phase')).toHaveLength(0);
          expect(ofType(ev, 'rep')).toHaveLength(0);
        },
      ),
      RUNS,
    );
  });
});

describe('property sweep: near-side entry on normalised metrics', () => {
  // Property 26 (R6a.3): exact far-edge samples, any h up to half the width, gaps from 0, normHysteresis.
  it('P26 (near-side entry, exact offset metric): a single far-edge sample enters the adjacent phase', () => {
    fc.assert(
      fc.property(
        quarter(-2, 0),
        quarter(0.5, 2),
        quarter(0, 1),
        quarter(0.5, 2),
        fc.integer({ min: 1, max: 8 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (lowMin, lowW, gap, upW, hq, frac) => {
          const lower = { min: lowMin, max: lowMin + lowW };
          const upper = { min: lower.max + gap, max: lower.max + gap + upW };
          const h = Math.min(hq / 8, lowW / 2, upW / 2);
          fc.pre(h > 0);
          for (const order of [[lower, upper], [upper, lower]]) {
            const spec = exactSpec(order, h);
            const lo = spec.phases[order[0] === lower ? 0 : 1]!;
            const up = spec.phases[order[0] === lower ? 1 : 0]!;
            // In (upper.max - h, upper.max]: frac 0 is upper.max itself.
            const vUp = upper.max - frac * h * (1 - 1e-9);
            const e1 = createEngine(spec);
            e1.push(exactFrame(0, (lower.min + lower.max) / 2));
            expect(e1.phase).toBe(lo.id);
            e1.push(exactFrame(50, vUp));
            expect(e1.phase).toBe(up.id);
            // In [lower.min, lower.min + h).
            const vDown = lower.min + frac * h * (1 - 1e-9);
            const e2 = createEngine(spec);
            e2.push(exactFrame(0, (upper.min + upper.max) / 2));
            expect(e2.phase).toBe(up.id);
            e2.push(exactFrame(50, vDown));
            expect(e2.phase).toBe(lo.id);
          }
        },
      ),
      RUNS,
    );
  });
});

describe('property sweep: stale advance (R6d.6, R6f.3)', () => {
  // Property 19b (R6d.6): advance(t) with t not newer than the latest frame changes nothing,
  // so it does not restart a pending debounce.
  it('P19b (stale advance): advance(t <= latest frame t) never changes the events', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.constantFrom(0.4, 0.4, 0, NaN), fc.integer({ min: 1, max: 200 }), fc.integer({ min: 0, max: 300 })), {
          maxLength: 60,
        }),
        (steps) => {
          const spec = formSpec({ max: 0.25 });
          const plain = createEngine(spec);
          const stale = createEngine(spec);
          let t = 0;
          for (const [d, dt, back] of steps) {
            t += dt;
            const f = Number.isNaN(d) ? nanFrame(t) : offsetFrame(t, d);
            const a = plain.push(f);
            const b = stale.push(f);
            expect(stale.advance(t - back)).toEqual([]);
            expect(b).toEqual(a);
          }
        },
      ),
      RUNS,
    );
  });
});
