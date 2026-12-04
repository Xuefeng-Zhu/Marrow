import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createEngine,
  parseFixture,
  parseMovementSpec,
  replay,
  type Fixture,
  type MarrowEvent,
  type MovementSpec,
} from 'marrow-core';

export const SPEC_PATH = fileURLToPath(new URL('../../../packages/marrow-core/specs/elbow-cycle.json', import.meta.url));
export const FIXTURE_PATH = fileURLToPath(
  new URL('../../../packages/marrow-core/fixtures/elbow-cycle-3reps.json', import.meta.url),
);

/** One threshold edit, applied to a copy of the raw spec JSON before it is validated. */
export interface ThresholdChange {
  id: string;
  /** Human-readable label, for example `formRules[elbow-drift].max`. */
  field: string;
  from: number;
  to: number;
  /** Returns the edited copy. Throws if the spec does not hold `from` at that field. */
  apply(raw: unknown): unknown;
}

type RawSpec = { phases: { id: string; min: number; max: number }[]; formRules: { id: string; max?: number }[] };

function edit(id: string, field: string, from: number, to: number, set: (s: RawSpec) => { get: number; put: () => void }): ThresholdChange {
  return {
    id,
    field,
    from,
    to,
    apply(raw) {
      const copy = structuredClone(raw) as RawSpec;
      const slot = set(copy);
      if (slot.get !== from) throw new Error(`${field} is ${slot.get}, expected ${from}`);
      slot.put();
      return copy;
    },
  };
}

/** The changes the demo knows. Each edits one number in the spec JSON. */
export const CHANGES: Readonly<Record<string, ThresholdChange>> = {
  'drift-limit': edit('drift-limit', 'formRules[elbow-drift].max', 0.25, 0.45, (s) => {
    const rule = s.formRules.find((r) => r.id === 'elbow-drift')!;
    return { get: rule.max!, put: () => (rule.max = 0.45) };
  }),
  'bent-band': edit('bent-band', 'phases[bent].max', 70, 55, (s) => {
    const phase = s.phases.find((p) => p.id === 'bent')!;
    return { get: phase.max, put: () => (phase.max = 55) };
  }),
};

export const DEFAULT_CHANGE = 'drift-limit';

export function loadInputs(): { rawSpec: unknown; fixture: Fixture } {
  const rawSpec: unknown = JSON.parse(readFileSync(SPEC_PATH, 'utf8'));
  const fixture = parseFixture(JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')));
  return { rawSpec, fixture };
}

export function toSpec(raw: unknown): MovementSpec {
  const r = parseMovementSpec(raw);
  if (!r.ok) throw new Error(`invalid spec: ${r.issues.map((i) => `${i.path} ${i.message}`).join('; ')}`);
  return r.spec;
}

/** Replay every frame through a fresh engine, without smoothing, and collect the events in order. */
export function runReplay(spec: MovementSpec, fixture: Fixture): MarrowEvent[] {
  const engine = createEngine(spec);
  const events: MarrowEvent[] = [];
  for (const frame of replay(fixture)) events.push(...engine.push(frame));
  return events;
}

export interface Tally {
  reps: number;
  warnings: { t: number; ruleId: string }[];
}

export function tally(events: readonly MarrowEvent[]): Tally {
  return {
    reps: events.filter((e) => e.type === 'rep').length,
    warnings: events.flatMap((e) => (e.type === 'form:warning' ? [{ t: e.t, ruleId: e.ruleId }] : [])),
  };
}

export interface ThresholdDemo {
  change: ThresholdChange;
  before: MarrowEvent[];
  after: MarrowEvent[];
}

export function runThresholdDemo(changeId: string = DEFAULT_CHANGE): ThresholdDemo {
  const change = CHANGES[changeId];
  if (!change) throw new Error(`unknown change "${changeId}". Known: ${Object.keys(CHANGES).join(', ')}`);
  const { rawSpec, fixture } = loadInputs();
  const before = runReplay(toSpec(rawSpec), fixture);
  const after = runReplay(toSpec(change.apply(rawSpec)), fixture);
  return { change, before, after };
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Short one-line form of an event. `hold:tick` is left out of the table (one every 500 ms). */
export function describeEvent(e: MarrowEvent): string {
  switch (e.type) {
    case 'phase':
      return `phase ${e.from ?? '-'} > ${e.to}`;
    case 'rep':
      return `REP ${e.count}`;
    case 'hold:start':
    case 'hold:tick':
      return `${e.type} ${e.holdId}`;
    case 'hold:end':
      return `hold:end ${e.holdId} ${e.durationMs}ms ${e.reason}`;
    case 'form:warning':
      return `WARN ${e.ruleId} (${r2(e.value)})`;
    case 'rom:sample':
      return `rom ${e.metric} ${Math.round(e.min)}..${Math.round(e.max)}`;
  }
}

/**
 * Two columns in arrival order, aligned on the events both runs share (a longest common subsequence
 * of time and text). Rows that differ are marked with `*`.
 */
export function sideBySide(before: readonly MarrowEvent[], after: readonly MarrowEvent[], width = 44): string[] {
  const shown = (es: readonly MarrowEvent[]) => es.filter((e) => e.type !== 'hold:tick');
  const a = shown(before);
  const b = shown(after);
  const key = (e: MarrowEvent) => `${e.t} ${describeEvent(e)}`;
  const ka = a.map(key);
  const kb = b.map(key);
  // lcs[i][j]: length of the longest common subsequence of ka[i..] and kb[j..].
  const lcs = Array.from({ length: ka.length + 1 }, () => new Array<number>(kb.length + 1).fill(0));
  for (let i = ka.length - 1; i >= 0; i--) {
    for (let j = kb.length - 1; j >= 0; j--) {
      lcs[i]![j] = ka[i] === kb[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const cell = (e: MarrowEvent | undefined) => (e ? `${String(e.t).padStart(5)}  ${describeEvent(e)}` : '').padEnd(width);
  const rows: string[] = [`  ${'before'.padEnd(width)} | after`, `  ${'-'.repeat(width)} | ${'-'.repeat(width)}`];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && ka[i] === kb[j]) {
      rows.push(`  ${cell(a[i])} | ${cell(b[j])}`.trimEnd());
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      rows.push(`* ${cell(a[i])} |`);
      i++;
    } else {
      rows.push(`* ${''.padEnd(width)} | ${cell(b[j])}`.trimEnd());
      j++;
    }
  }
  return rows;
}

export function formatDemo(demo: ThresholdDemo): string {
  const tb = tally(demo.before);
  const ta = tally(demo.after);
  const warn = (t: Tally) => `${t.warnings.length}${t.warnings.length ? ` (${t.warnings.map((w) => `${w.ruleId}@${w.t}`).join(', ')})` : ''}`;
  return [
    `spec    packages/marrow-core/specs/elbow-cycle.json`,
    `clip    packages/marrow-core/fixtures/elbow-cycle-3reps.json`,
    `change  ${demo.change.field}: ${demo.change.from} -> ${demo.change.to} (in memory; no file is written)`,
    '',
    ...sideBySide(demo.before, demo.after),
    '',
    `reps      before ${tb.reps}   after ${ta.reps}`,
    `warnings  before ${warn(tb)}   after ${warn(ta)}`,
  ].join('\n');
}
