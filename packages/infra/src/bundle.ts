import { buildSync } from "esbuild";

/**
 * Bundle one APPSYNC_JS resolver into a single ES module. AppSync provides
 * `@aws-appsync/utils` at runtime, so it stays external; local imports are inlined.
 */
export function bundleResolver(entry: string): string {
  const result = buildSync({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "esm",
    target: "esnext",
    platform: "node",
    external: ["@aws-appsync/utils"],
    sourcemap: "inline",
    sourcesContent: false,
    logLevel: "silent",
  });
  const file = result.outputFiles[0];
  if (file === undefined) throw new Error(`esbuild produced no output for ${entry}`);
  return file.text;
}
