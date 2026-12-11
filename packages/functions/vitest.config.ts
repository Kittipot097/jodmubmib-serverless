import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // handler.ts only wires the AWS clients to processUpload; the deployed smoke test runs it.
      exclude: ["src/**/*.test.ts", "src/**/handler.ts"],
      thresholds: { lines: 90, functions: 90, branches: 85, statements: 90 },
    },
  },
});
