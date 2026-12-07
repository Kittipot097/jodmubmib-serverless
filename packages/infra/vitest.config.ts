import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Synthesising the stack bundles every resolver with esbuild.
    testTimeout: 30_000,
    coverage: {
      provider: "v8",
      // Resolver handlers only run inside APPSYNC_JS; they are covered by test/evaluate.
      include: ["src/resolvers/mapping.ts", "src/resolvers/keys.ts", "src/stack.ts", "src/bundle.ts"],
      thresholds: { lines: 90, functions: 90, branches: 85, statements: 90 },
    },
  },
});
