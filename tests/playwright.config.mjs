import { defineConfig } from '@playwright/test';

const demo = process.env.SMOKE_DEMO === '1';

for (const key of ['SMOKE_API_URL', 'SMOKE_WEB_URL']) {
  const url = new URL(process.env[key] || 'http://invalid');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error(`${key} wajib menunjuk localhost; jalankan npm run test:smoke.`);
}

export default defineConfig({
  testDir: './smoke',
  workers: 1,
  fullyParallel: false,
  maxFailures: 1,
  timeout: demo ? 300000 : 60000,
  expect: { timeout: 10000 },
  reporter: [['list'], ['html', { outputFolder: demo ? 'playwright-report-demo' : 'playwright-report', open: 'never' }]],
  outputDir: demo ? 'test-results-demo' : 'test-results',
  use: {
    baseURL: process.env.SMOKE_WEB_URL,
    browserName: 'chromium',
    channel: process.env.SMOKE_BROWSER_CHANNEL || 'chrome',
    headless: !demo,
    launchOptions: { slowMo: demo ? Number(process.env.SMOKE_DEMO_SLOW_MS) : 0, args: demo ? ['--start-maximized'] : [] },
    viewport: demo ? null : { width: 1440, height: 1000 },
    locale: 'id-ID',
    timezoneId: 'Asia/Jakarta',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
