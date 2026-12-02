/**
 * Regression tests for review findings on the Steady specs and setup:
 * - a fast stand at 10 to 15 fps skipped the narrow `standing` entry band and lost a chair stand,
 * - the sway debounce carried across a pose-loss gap,
 * - the chair-stand setup did not say which side faces the camera.
 */
import { createEngine, type Frame, type Landmark, type MarrowEvent } from 'marrow-core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TEST_BY_ID, TESTS } from '../tests';

const DEG = Math.PI / 180;

function pose(points: Record<number, [number, number]>): Landmark[] {
  const out = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 }));
  for (const [i, [x, y]] of Object.entries(points)) out[Number(i)] = { x, y, z: 0, visibility: 1 };
  return out;
}

/** Left leg with the given hip-knee-ankle angle. */
function legFrame(t: number, angle: number): Frame {
  const knee: [number, number] = [0.5, 0.6];
  return {
    t,
    landmarks: pose({ 23: [0.5, 0.4], 25: knee, 27: [knee[0] + 0.2 * Math.sin(angle * DEG), knee[1] - 0.2 * Math.cos(angle * DEG)] }),
  };
}

describe('chair stand at a low frame rate (review finding P1 #3)', () => {
  const spec = TEST_BY_ID['chair-stand'].spec;

  it('counts a quick stand sampled at 15 fps as 120, 140, 160, 175, 178', () => {
    const angles = [90, 90, 120, 140, 160, 175, 178, 178, 178, 178, 178, 150, 120, 95, 90];
    const engine = createEngine(spec);
    const ev = angles.flatMap((a, i) => engine.push(legFrame(i * 67, a)));
    expect(ev.filter((e) => e.type === 'rep')).toHaveLength(1);
  });

  it('property: a stand whose top is anywhere from 165 to 180 degrees counts at 10 to 30 fps, for any sampling offset', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 33, max: 100 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.integer({ min: 165, max: 180 }),
        (dt, phase, top) => {
          // Sit at 90, rise to `top` in 0.4 s, stay 0.3 s, sit back in 0.4 s and stay.
          const at = (ms: number): number => {
            if (ms < 300) return 90;
            if (ms < 700) return 90 + ((top - 90) * (ms - 300)) / 400;
            if (ms < 1000) return top;
            if (ms < 1400) return top - ((top - 90) * (ms - 1000)) / 400;
            return 90;
          };
          const engine = createEngine(spec);
          const ev: MarrowEvent[] = [];
          for (let t = phase * dt; t < 2200; t += dt) ev.push(...engine.push(legFrame(t, at(t))));
          // The 300 ms top gets at least 3 samples, all at or above the entry edge 155 + 8.
          expect(ev.filter((e) => e.type === 'rep')).toHaveLength(1);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('single-leg stance sway across pose loss (review finding P1 #2)', () => {
  const spec = TEST_BY_ID['single-leg-stance-left'].spec;

  /** Torso length 0.4. `lift` is footLift, `sway` is (left hip - left ankle) x, both in torso units. */
  function stanceFrame(t: number, lift: number, sway: number): Frame {
    const ankle: [number, number] = [0.45 - sway * 0.4, 0.95];
    return {
      t,
      landmarks: pose({
        11: [0.4, 0.2],
        12: [0.5, 0.2],
        23: [0.45, 0.6],
        24: [0.55, 0.6],
        27: ankle,
        28: [0.55, ankle[1] + lift * 0.4],
      }),
    };
  }

  it('restarts the sway debounce after an 800 ms pose loss', () => {
    const engine = createEngine(spec);
    const ev: MarrowEvent[] = [];
    for (let t = 0; t < 1000; t += 33) ev.push(...engine.push(stanceFrame(t, -0.4, 0)));
    expect(engine.phase).toBe('lifted');
    ev.push(...engine.push(stanceFrame(1000, -0.4, 0.27)));
    for (let t = 1033; t < 1800; t += 33) ev.push(...engine.advance(t));
    ev.push(...engine.push(stanceFrame(1800, -0.4, 0.26)));
    expect(ev.filter((e) => e.type === 'form:warning')).toEqual([]);
    // The hold survives the gap (shorter than holdGapMs), and a sustained sway still warns.
    expect(ev.filter((e) => e.type === 'hold:end')).toEqual([]);
    const later = [1900, 2000, 2100].flatMap((t) => engine.push(stanceFrame(t, -0.4, 0.26)));
    expect(later.filter((e) => e.type === 'form:warning')).toHaveLength(1);
  });
});

describe('setup names the side that faces the camera (review finding P2 #10)', () => {
  it.each(TESTS.map((t) => [t.id, t] as const))('%s', (_, test) => {
    const points = Object.values(test.spec.metrics).flatMap((m) => [...m.points]);
    const sides = new Set(points.map((p) => (p.startsWith('left') ? 'left' : p.startsWith('right') ? 'right' : 'none')));
    if (sides.size !== 1 || sides.has('none')) return;
    const side = [...sides][0]!;
    const text = [...test.setup, test.script.intro].join(' ');
    expect(text).toMatch(new RegExp(`${side} (side|leg|arm)[^.]*(toward|nearest)[^.]*camera|${side} (side|leg|arm) toward the camera`));
  });

  it('the chair stand asks for the left side toward the camera', () => {
    expect(TEST_BY_ID['chair-stand'].setup.join(' ')).toMatch(/left side toward the camera/);
  });
});
