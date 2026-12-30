import { defineConfig, devices } from '@playwright/test';
import fs from 'fs';

const preinstalledHeadlessShell =
  '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';

const launchOptions = {
  args: ['--no-sandbox', '--disable-setuid-sandbox'],
  ...(fs.existsSync(preinstalledHeadlessShell) ? { executablePath: preinstalledHeadlessShell } : {}),
};

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:3000',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    launchOptions,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  ...(process.env.CI
    ? {
        webServer: {
          command: 'npm start',
          url: 'http://127.0.0.1:3000',
          reuseExistingServer: false,
          timeout: 60_000,
        },
      }
    : {}),
});
