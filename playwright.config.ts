import { defineConfig, devices } from "@playwright/test";

// Locally you can reuse the installed Edge via PW_CHANNEL=msedge to avoid
// downloading Playwright browsers; CI installs Chromium and leaves it unset.
const channel = process.env.PW_CHANNEL;

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: /.*\.spec\.ts/,
  timeout: 90_000,
  expect: { timeout: 12_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: "http://localhost:5173",
    trace: "retain-on-failure",
    ...(channel ? { channel } : {}),
    launchOptions: {
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
      ],
    },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 1100 } },
    },
  ],
  webServer: [
    {
      command: "go run ./cmd/server",
      cwd: "apps/server",
      url: "http://localhost:8080/api/v1/health",
      reuseExistingServer: true,
      timeout: 180_000,
    },
    {
      command: "npm run dev -w apps/web",
      url: "http://localhost:5173",
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
});
