import { defineConfig, devices } from '@playwright/test';

/**
 * Browser smoke test of both apps' demo paths (`npm run smoke`). Not part of `npm test`.
 * Each app is built and served with `vite preview`. Needs Chromium: `npx playwright install chromium`
 * (on Linux, `npx playwright install-deps chromium` once for the system libraries).
 */
// Loopback never goes through an HTTP(S)_PROXY, or the webServer readiness check would ask the proxy.
for (const key of ['NO_PROXY', 'no_proxy']) {
  const list = (process.env[key] ?? '').split(',').filter(Boolean);
  process.env[key] = [...new Set([...list, '127.0.0.1', 'localhost'])].join(',');
}

const RATTLE_PORT = 4311;
const STEADY_PORT = 4312;

const serve = (app: string, port: number) => ({
  command: `npx vite build --logLevel warn && npx vite preview --port ${port} --strictPort --host 127.0.0.1`,
  cwd: `../../apps/${app}`,
  url: `http://127.0.0.1:${port}/`,
  timeout: 120_000,
  reuseExistingServer: false,
});

export default defineConfig({
  testDir: '.',
  testMatch: '*.smoke.ts',
  timeout: 90_000,
  retries: 0,
  reporter: 'list',
  outputDir: 'test-results',
  use: { ...devices['Desktop Chrome'], trace: 'off' },
  projects: [
    { name: 'rattle-reps', testMatch: 'rattle-reps.smoke.ts', use: { baseURL: `http://127.0.0.1:${RATTLE_PORT}/` } },
    { name: 'steady', testMatch: 'steady.smoke.ts', use: { baseURL: `http://127.0.0.1:${STEADY_PORT}/` } },
  ],
  webServer: [serve('rattle-reps', RATTLE_PORT), serve('steady', STEADY_PORT)],
});
