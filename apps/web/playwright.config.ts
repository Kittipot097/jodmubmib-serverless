import { defineConfig, devices } from "@playwright/test";

// Not 3000: that port is the usual `next dev` port, and the E2E run must own its server.
const PORT = 3210;

/**
 * Browser tests against the production build (`next build` first; `turbo run e2e` does that).
 * The server runs with the in-memory store, so no AWS account is needed, here or in CI.
 */
export default defineConfig({
  testDir: "e2e",
  // One flow that changes server state (it confirms a receipt), so the tests run in order.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `next start -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
    // An empty APPSYNC_URL wins over apps/web/.env.local and selects the in-memory store.
    env: { APPSYNC_URL: "" },
  },
});
