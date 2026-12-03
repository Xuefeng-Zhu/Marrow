/**
 * Replays the elbow-cycle demo clip through the unchanged marrow-core engine twice: once with
 * `specs/elbow-cycle.json` as committed, once with one threshold changed in memory. Prints the two
 * event lists side by side. Nothing is written to disk.
 *
 *   npm run demo:threshold                  # formRules[elbow-drift].max 0.25 -> 0.45
 *   npm run demo:threshold -- bent-band     # phases[bent].max 70 -> 55
 */
import { CHANGES, DEFAULT_CHANGE, formatDemo, runThresholdDemo } from './src/threshold';

const id = process.argv[2] ?? DEFAULT_CHANGE;
if (!(id in CHANGES)) {
  console.error(`unknown change "${id}". Known: ${Object.keys(CHANGES).join(', ')}`);
  process.exit(1);
}
console.log(formatDemo(runThresholdDemo(id)));
