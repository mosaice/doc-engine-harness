import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  workers: 3,
  timeout: 25_000,
  retries: 0,
  reporter: [["list"], ["./e2e/harness-diagnostic-reporter.ts"]],
  use: {
    baseURL: "http://127.0.0.1:4173",
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    headless: true,
  },
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173",
    // Always boot a fresh Vite server so E2E never runs against a stale bundle.
    reuseExistingServer: false,
    timeout: 20_000,
  },
});
