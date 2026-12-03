import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHANGES, SPEC_PATH, formatDemo, loadInputs, runThresholdDemo, tally } from './threshold';

const strip = (es: { type: string; t: number }[], drop: (e: { type: string; t: number }) => boolean) =>
  es.filter((e) => !drop(e));

describe('threshold-change replay', () => {
  it('baseline: the committed spec gives 3 reps and one elbow-drift warning at 4.5 s', () => {
    const { before } = runThresholdDemo('drift-limit');
    const t = tally(before);
    expect(t.reps).toBe(3);
    expect(t.warnings).toEqual([{ t: 4500, ruleId: 'elbow-drift' }]);
  });

  it('drift-limit 0.25 -> 0.45 removes the warning and changes nothing else', () => {
    const { before, after } = runThresholdDemo('drift-limit');
    expect(tally(after)).toEqual({ reps: 3, warnings: [] });
    expect(after).toEqual(strip(before, (e) => e.type === 'form:warning'));
  });

  it('bent-band 70 -> 55 drops every bent phase, so no rep, hold or (bent-scoped) warning remains', () => {
    const { before, after } = runThresholdDemo('bent-band');
    expect(tally(before).reps).toBe(3);
    expect(tally(after)).toEqual({ reps: 0, warnings: [] });
    expect(after).toEqual([{ type: 'phase', t: 0, from: null, to: 'extended' }]);
  });

  it('the change is made on a copy: the loaded spec and the file on disk keep their values', () => {
    const onDisk = readFileSync(SPEC_PATH, 'utf8');
    const { rawSpec } = loadInputs();
    const snapshot = structuredClone(rawSpec);
    for (const change of Object.values(CHANGES)) change.apply(rawSpec);
    expect(rawSpec).toEqual(snapshot);
    runThresholdDemo('drift-limit');
    runThresholdDemo('bent-band');
    expect(readFileSync(SPEC_PATH, 'utf8')).toBe(onDisk);
  });

  it('a change refuses to apply when the spec no longer holds the expected value', () => {
    const { rawSpec } = loadInputs();
    const edited = CHANGES['drift-limit']!.apply(rawSpec);
    expect(() => CHANGES['drift-limit']!.apply(edited)).toThrow(/expected 0.25/);
  });

  it('the printout marks the differing rows and reports both tallies', () => {
    const text = formatDemo(runThresholdDemo('drift-limit'));
    const marked = text.split('\n').filter((l) => l.startsWith('*'));
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatch(/^\* +4500 {2}WARN elbow-drift \(0\.4\) +\|$/);
    expect(text).toContain('reps      before 3   after 3');
    expect(text).toContain('warnings  before 1 (elbow-drift@4500)   after 0');
  });
});
