import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { settings } from './settings.mjs';

const artifacts = fileURLToPath(new URL('./artifacts/', import.meta.url));
export default defineConfig({
  testDir: '.',
  testMatch: 'deployment.spec.mjs',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  maxFailures: 1,
  timeout: Math.max(90000, settings.socketTimeout * 3 + 15000),
  expect: { timeout: 15000 },
  reporter: [['list'], ['html', { outputFolder: join(artifacts, 'report'), open: 'never' }], ['json', { outputFile: join(artifacts, 'results.json') }]],
  outputDir: join(artifacts, 'test-results'),
  metadata: { target: settings.origin, environment: settings.environment, profile: settings.profile, telemetryExpectation: settings.telemetry, reference: settings.manifest?.reference || 'public-only' },
  use: {
    baseURL: settings.origin,
    browserName: 'chromium',
    channel: process.env.SMOKE_BROWSER_CHANNEL || 'chrome',
    headless: process.env.DEPLOY_SMOKE_HEADED !== '1',
    viewport: { width: 1440, height: 1000 },
    locale: 'id-ID',
    timezoneId: 'Asia/Jakarta',
    ignoreHTTPSErrors: false,
    // Trace/HAR/video bisa memuat token, password, dan data nyata. Tidak direkam.
    trace: 'off',
    video: 'off',
    screenshot: 'only-on-failure',
  },
});
