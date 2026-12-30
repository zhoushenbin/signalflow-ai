import { defineConfig, devices } from '@playwright/test';

const BASE_URL = 'http://127.0.0.1:3101';
const CHROME_CHANNEL = process.env.PLAYWRIGHT_CHROME_CHANNEL?.trim() || undefined;

const chromiumUse = {
  ...devices['Desktop Chrome'],
  ...(CHROME_CHANNEL ? { channel: CHROME_CHANNEL } : {}),
};

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never' }]]
    : [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: 'ui-e2e',
      testMatch: /tests\/e2e\/.*\.spec\.ts/,
      use: {
        ...chromiumUse,
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'api-contract',
      testMatch: /tests\/api\/.*\.spec\.ts/,
      use: {
        baseURL: BASE_URL,
      },
    },
    {
      name: 'ai-evals',
      testMatch: /tests\/evals\/.*\.spec\.ts/,
      use: {
        baseURL: BASE_URL,
      },
    },
  ],
  webServer: {
    command: 'PORT=3101 HOSTNAME=127.0.0.1 STORAGE_DRIVER=memory npm run start',
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
