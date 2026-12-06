import { defineConfig } from '@playwright/test';

const baseURL = process.env.BRIDGELAB_IMP_TEST_URL ?? 'http://127.0.0.1:5217';

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'v521-imp-robots.spec.ts',
  workers: 1,
  timeout: 90_000,
  outputDir: 'artifacts/v521-imp-robots/test-results',
  reporter: [['list'], ['json', { outputFile: 'artifacts/v521-imp-robots/browser-results.json' }]],
  use: { baseURL, channel: 'msedge', serviceWorkers: 'block', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: process.env.BRIDGELAB_IMP_TEST_URL ? undefined : {
    command: process.env.BRIDGELAB_IMP_TEST_DEV === '1' ? 'npm run dev -- --port 5217 --strictPort' : 'npm run preview -- --port 5217 --strictPort',
    url: baseURL, reuseExistingServer: false,
  },
});
