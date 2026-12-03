import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const CORE = join(ROOT, 'packages/marrow-core');
/** The core the demo actually runs. Usually CORE, but a linked node_modules can point elsewhere. */
const RESOLVED = dirname(dirname(realpathSync(createRequire(import.meta.url).resolve('marrow-core'))));
const WATCHED = [...new Set([CORE, RESOLVED])].flatMap((dir) =>
  ['src', 'specs', 'fixtures', 'package.json'].map((p) => join(dir, p)),
);

function files(path: string): string[] {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((name) => files(join(path, name)));
}

/** sha256 of every file of the core's engine source, specs and fixtures, keyed by absolute path. */
function fingerprint(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of WATCHED.flatMap(files).sort()) {
    out[f] = createHash('sha256').update(readFileSync(f)).digest('hex');
  }
  return out;
}

describe('the threshold demo does not touch marrow-core', () => {
  it('running `npm run demo:threshold` for every change leaves every core file byte-identical', () => {
    const before = fingerprint();
    expect(Object.keys(before)).toContain(join(CORE, 'src/engine/engine.ts'));
    expect(Object.keys(before)).toContain(join(CORE, 'specs/elbow-cycle.json'));
    for (const change of ['drift-limit', 'bent-band']) {
      const out = execFileSync('npm', ['run', '--silent', 'demo:threshold', '--', change], { cwd: ROOT, encoding: 'utf8' });
      expect(out).toContain('(in memory; no file is written)');
    }
    expect(fingerprint()).toEqual(before);
  }, 60000);

  it('the demo imports the core only through its public entry and never writes files', () => {
    for (const f of ['src/threshold.ts', 'threshold-demo.ts']) {
      const src = readFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), 'utf8');
      expect(src).not.toMatch(/marrow-core\/src|packages\/marrow-core\/src/);
      expect(src).not.toMatch(/\b(writeFile|appendFile|rm|unlink|rename|copyFile|mkdir)(Sync)?\b/);
    }
  });
});
