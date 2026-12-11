// End-to-end check of the deployed extraction pipeline (S3 → EventBridge → Lambda → Bedrock →
// DynamoDB). Uses its own user id and deletes what it creates.
//
//   pnpm --filter @jodmubmib/infra extract-smoke
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { CloudWatchLogsClient, FilterLogEventsCommand } from "@aws-sdk/client-cloudwatch-logs";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { documentId, scoreExtraction, type ReceiptDocument } from "@jodmubmib/domain";
import { documentSk, userPk } from "@jodmubmib/domain/table";
import { EVAL_RECEIPTS } from "@jodmubmib/functions/eval-receipts";
import { uploadKey } from "@jodmubmib/functions/upload";
import { REGION, stackOutputs } from "./aws";

const USER = "user_smoke";
const { TableName, UploadsBucketName, ExtractLogGroupName } = await stackOutputs();
const s3 = new S3Client({ region: REGION });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
const logs = new CloudWatchLogsClient({ region: REGION });
const imagesDir = path.join(path.dirname(createRequire(import.meta.url).resolve("@jodmubmib/functions/eval-receipts")), "images");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let failures = 0;
function check(name: string, pass: boolean, detail = ""): void {
  if (!pass) failures++;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

async function getDoc(id: string): Promise<ReceiptDocument | undefined> {
  const { Item } = await ddb.send(new GetCommand({ TableName, Key: { PK: userPk(USER), SK: documentSk(id) }, ConsistentRead: true }));
  return Item as ReceiptDocument | undefined;
}

async function upload(id: string, body: Uint8Array): Promise<string> {
  const key = uploadKey(USER, id, "png");
  await s3.send(new PutObjectCommand({ Bucket: UploadsBucketName, Key: key, Body: body, ContentType: "image/png" }));
  return key;
}

/** Wait until the document leaves uploaded/extracting (or the timeout passes). */
async function settled(id: string, timeoutMs = 90_000): Promise<ReceiptDocument | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const doc = await getDoc(id);
    if ((doc && doc.status !== "uploaded" && doc.status !== "extracting") || Date.now() > deadline) return doc;
    await sleep(2_000);
  }
}

async function loggedOutcomes(id: string, since: number): Promise<string[]> {
  const { events = [] } = await logs.send(
    new FilterLogEventsCommand({ logGroupName: ExtractLogGroupName, startTime: since, filterPattern: `"${id}"` }),
  );
  return events.flatMap((e) => {
    const match = /"outcome":\{"kind":"(\w+)"/.exec(e.message ?? "");
    return match?.[1] ? [match[1]] : [];
  });
}

const created: { id: string; key: string }[] = [];
const started = Date.now();
try {
  // 1. A real receipt image becomes needs_review with the extracted data.
  const receipt = EVAL_RECEIPTS[0];
  if (!receipt) throw new Error("no eval receipts");
  const goodId = documentId(Date.now(), randomBytes(10));
  const image = new Uint8Array(await readFile(path.join(imagesDir, `${receipt.id}.png`)));
  created.push({ id: goodId, key: await upload(goodId, image) });
  const doc = await settled(goodId);
  check("receipt image → needs_review", doc?.status === "needs_review", `status ${doc?.status}${doc?.status === "failed" ? `: ${doc.reason}` : ""}`);
  if (doc?.status === "needs_review") {
    const score = scoreExtraction(doc.extracted, receipt.truth);
    check("extraction matches the ground truth (F1 ≥ 0.8)", score.f1 >= 0.8, `F1 ${score.f1.toFixed(3)}`);
    check("mileage and total read exactly", doc.extracted.mileage === receipt.truth.mileage && doc.extracted.total_amount === receipt.truth.total_amount);
  }

  // 2. The same object uploaded again (a second event) does not run the model again.
  const before = JSON.stringify(await getDoc(goodId));
  await upload(goodId, image);
  let outcomes: string[] = [];
  for (let i = 0; i < 20 && !outcomes.includes("skipped"); i++) {
    await sleep(3_000);
    outcomes = await loggedOutcomes(goodId, started);
  }
  check("duplicate event is skipped", outcomes.includes("skipped"), `logged outcomes: ${outcomes.join(", ") || "none"}`);
  check("document unchanged by the duplicate", JSON.stringify(await getDoc(goodId)) === before);

  // 3. Bytes that are not an image fail at once, without retries.
  const badId = documentId(Date.now(), randomBytes(10));
  created.push({ id: badId, key: await upload(badId, new TextEncoder().encode("not an image")) });
  const bad = await settled(badId, 60_000);
  check(
    "corrupt image → failed, not retried",
    bad?.status === "failed" && bad.retryable === false && bad.reason.startsWith("model_rejected"),
    bad?.status === "failed" ? bad.reason.slice(0, 100) : `status ${bad?.status}`,
  );
} finally {
  for (const { id, key } of created) {
    await s3.send(new DeleteObjectCommand({ Bucket: UploadsBucketName, Key: key }));
    await ddb.send(new DeleteCommand({ TableName, Key: { PK: userPk(USER), SK: documentSk(id) } }));
  }
  console.log(`cleaned up ${created.length} test document(s)`);
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exitCode = failures === 0 ? 0 : 1;
