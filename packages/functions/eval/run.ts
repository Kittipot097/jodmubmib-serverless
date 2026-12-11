// Run the extraction eval against Bedrock: each synthetic receipt goes through the same extractor
// the Lambda uses, and the result is scored field by field against the ground truth.
// Writes eval/RESULTS.md. Costs well under one US cent per run with Claude Haiku 4.5.
//
//   pnpm --filter @jodmubmib/functions eval
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { scoreExtraction, type EvalScore } from "@jodmubmib/domain";
import { createBedrockExtractor } from "../src/extract/bedrock";
import { EXTRACTION_MODEL_ID } from "../src/model";
import { EVAL_RECEIPTS } from "./receipts";

const here = path.dirname(fileURLToPath(import.meta.url));
const modelId = process.env.MODEL_ID ?? EXTRACTION_MODEL_ID;
const extractor = createBedrockExtractor(new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? "ap-southeast-1" }), modelId);

type Row = { id: string; checks: string; score: EvalScore | null; error?: string; misses: string[]; tokens: number; ms: number };
const rows: Row[] = [];

for (const receipt of EVAL_RECEIPTS) {
  const bytes = new Uint8Array(await readFile(path.join(here, "images", `${receipt.id}.png`)));
  const started = Date.now();
  const result = await extractor.extract({ bytes, format: "png" });
  const ms = Date.now() - started;
  if (!result.ok) {
    rows.push({ id: receipt.id, checks: receipt.checks, score: null, error: `${result.error.kind}: ${result.error.message}`, misses: [], tokens: 0, ms });
    console.log(`${receipt.id}: ${result.error.kind}`);
    continue;
  }
  const score = scoreExtraction(result.value.data, receipt.truth);
  const misses = score.fields.filter((f) => !f.truePositive).map((f) => `${f.field} (${f.falsePositive ? "wrong/extra" : "missed"})`);
  const tokens = result.value.usage.inputTokens + result.value.usage.outputTokens;
  rows.push({ id: receipt.id, checks: receipt.checks, score, misses, tokens, ms });
  console.log(`${receipt.id}: F1 ${score.f1.toFixed(3)}${misses.length ? `  misses: ${misses.join(", ")}` : ""}`);
}

const scored = rows.filter((r): r is Row & { score: EvalScore } => r.score !== null);
const tp = scored.reduce((n, r) => n + r.score.truePositives, 0);
const fp = scored.reduce((n, r) => n + r.score.falsePositives, 0);
const fn = scored.reduce((n, r) => n + r.score.falseNegatives, 0);
const precision = tp / (tp + fp || 1);
const recall = tp / (tp + fn || 1);
const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
const fmt = (n: number) => n.toFixed(3);

const report = `# Extraction eval

Model: \`${modelId}\` via Bedrock Converse, forced tool use, temperature 0.
Run: ${new Date().toISOString().slice(0, 10)}. Receipts: ${EVAL_RECEIPTS.length} synthetic images (\`eval/receipts.ts\`).

**Micro-averaged over all fields: precision ${fmt(precision)}, recall ${fmt(recall)}, F1 ${fmt(f1)}**
(${tp} correct, ${fp} wrong or extra, ${fn} missed; failed calls: ${rows.length - scored.length}).

| Receipt | What it checks | F1 | Not matched | Tokens | Latency |
|---|---|---|---|---|---|
${rows
  .map((r) => `| ${r.id} | ${r.checks} | ${r.score ? fmt(r.score.f1) : `error: ${r.error}`} | ${r.misses.join("<br>") || "—"} | ${r.tokens} | ${(r.ms / 1000).toFixed(1)} s |`)
  .join("\n")}

Scoring: \`scoreExtraction\` in \`packages/domain/src/scoring.ts\`. A field counts as correct when
it matches the ground truth; null in both is not counted. Line items are paired by name
similarity first. These receipts are clean, synthetic and few: this is a regression check for
the prompt and schema, not a measure of accuracy on real photos.
`;

await writeFile(path.join(here, "RESULTS.md"), report);
console.log(`\nP ${fmt(precision)}  R ${fmt(recall)}  F1 ${fmt(f1)}  → eval/RESULTS.md`);
if (scored.length < rows.length) process.exitCode = 1;
