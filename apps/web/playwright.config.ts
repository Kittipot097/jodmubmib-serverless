import { defineConfig, devices } from "@playwright/test";

// Not 3000: that port is the usual `next dev` port, and the E2E run must own its server.
const PORT = 3210;
// The same build again, with sign-in on: Cognito and AppSync are a local stand-in (stub-aws.mjs).
const SIGN_IN_PORT = 3211;
const STUB_PORT = 3212;
const signInOrigin = `http://localhost:${SIGN_IN_PORT}`;
const stubOrigin = `http://localhost:${STUB_PORT}`;

/**
 * Browser tests against the production build (`next build` first; `turbo run e2e` does that).
 * One server runs on sample data, the other against the stand-in, so no AWS account is needed,
 * here or in CI.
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
    trace: "retain-on-failure",
  },
  projects: [
    { name: "sample-data", testMatch: "a11y.spec.ts", use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${PORT}` } },
    { name: "sign-in", testMatch: "sign-in.spec.ts", use: { ...devices["Desktop Chrome"], baseURL: signInOrigin } },
  ],
  webServer: [
    {
      command: `next start -p ${PORT}`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: false,
      timeout: 60_000,
      // An empty APPSYNC_URL wins over apps/web/.env.local and selects the in-memory store.
      env: { APPSYNC_URL: "" },
    },
    {
      command: `node e2e/stub-aws.mjs ${STUB_PORT} ${signInOrigin}`,
      url: `${stubOrigin}/health`,
      reuseExistingServer: false,
    },
    {
      command: `next start -p ${SIGN_IN_PORT}`,
      url: `${signInOrigin}/sign-in`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        APPSYNC_URL: `${stubOrigin}/graphql`,
        COGNITO_SIGN_IN_URL: stubOrigin,
        COGNITO_CLIENT_ID: "stub-client",
        COGNITO_USER_POOL_ID: "ap-southeast-1_Stub",
        APP_ORIGIN: signInOrigin,
      },
    },
  ],
});
