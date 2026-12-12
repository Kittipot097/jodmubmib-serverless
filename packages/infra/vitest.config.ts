import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Synthesising the stack bundles every resolver and Lambda with esbuild. It runs in a
    // `beforeAll`, which has its own timeout (10 s by default): CI took 7–9 s, then timed out.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    coverage: {
      provider: "v8",
      // Resolver handlers only run inside APPSYNC_JS; they are covered by test/evaluate.
      include: ["src/resolvers/mapping.ts", "src/stack.ts", "src/bundle.ts"],
      thresholds: { lines: 90, functions: 90, branches: 85, statements: 90 },
    },
  },
});
