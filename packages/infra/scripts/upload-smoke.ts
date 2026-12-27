// End-to-end check of browser uploads and the Guardrail against the deployed stack:
// createUpload (AppSync → Lambda) → presigned POST to S3 → extraction → needs_review, plus the
// limits the signed policy and the bucket's CORS rule enforce, and the Guardrail's masking.
// Runs as a temporary user and deletes what it creates.
//
//   pnpm --filter @jodmubmib/infra upload-smoke
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { ApplyGuardrailCommand, BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { CloudWatchLogsClient, FilterLogEventsCommand } from "@aws-sdk/client-cloudwatch-logs";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DeleteObjectCommand, HeadObjectCommand, NotFound, S3Client } from "@aws-sdk/client-s3";
import { DeleteCommand, DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import type { ReceiptDocument } from "@jodmubmib/domain";
import { documentSk, userPk } from "@jodmubmib/domain/table";
import { EVAL_RECEIPTS } from "@jodmubmib/functions/eval-receipts";
import { MAX_IMAGE_BYTES, uploadKey } from "@jodmubmib/functions/upload";
import { graphql, REGION, stackOutputs } from "./aws";
import { withTestUsers, type TestUser } from "./test-user";

const outputs = await stackOutputs();
const WEB_ORIGIN = "http://localhost:3000";
const { GraphqlUrl, TableName, UploadsBucketName, GuardrailId, GuardrailVersion, ExtractLogGroupName } = outputs;
const s3 = new S3Client({ region: REGION });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
const bedrock = new BedrockRuntimeClient({ region: REGION });
const logs = new CloudWatchLogsClient({ region: REGION });
const imagesDir = path.join(path.dirname(createRequire(import.meta.url).resolve("@jodmubmib/functions/eval-receipts")), "images");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let failures = 0;
function check(name: string, pass: boolean, detail = ""): void {
  if (!pass) failures++;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

type Target = { documentId: string; url: string; fields: { name: string; value: string }[]; expiresAt: string };

const CREATE_UPLOAD = /* GraphQL */ `
  mutation ($imageType: ImageType!) {
    createUpload(imageType: $imageType) { documentId url fields { name value } expiresAt }
  }`;

async function createUpload(accessToken: string | null, imageType: "JPEG" | "PNG") {
  return graphql<{ createUpload: Target }>(GraphqlUrl, accessToken, CREATE_UPLOAD, { imageType });
}

/**
 * POST like a browser would: signed fields first, file last, with the web app's Origin.
 * `reset` is set when S3 closed the connection instead of answering. It does that sometimes for
 * a body it has already refused, while the client is still sending it.
 */
async function post(target: Target, body: Uint8Array, contentType: string, overrides: Record<string, string> = {}) {
  const form = new FormData();
  for (const { name, value } of target.fields) form.append(name, overrides[name] ?? value);
  form.append("file", new Blob([body], { type: contentType }), "receipt");
  try {
    const res = await fetch(target.url, { method: "POST", body: form, headers: { origin: WEB_ORIGIN } });
    return { status: res.status, text: await res.text(), allowOrigin: res.headers.get("access-control-allow-origin"), reset: false };
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code !== "ECONNRESET" && code !== "EPIPE") throw error;
    return { status: 0, text: code, allowOrigin: null, reset: true };
  }
}

async function preflight(origin: string) {
  const res = await fetch(`https://${UploadsBucketName}.s3.${REGION}.amazonaws.com/`, {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "POST" },
  });
  return { status: res.status, allowOrigin: res.headers.get("access-control-allow-origin") };
}

/** Whether S3 holds an object at this key. */
async function stored(key: string): Promise<boolean> {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: UploadsBucketName, Key: key }));
    return true;
  } catch (error) {
    if (error instanceof NotFound) return false;
    throw error;
  }
}

async function getDoc(user: TestUser, id: string): Promise<ReceiptDocument | undefined> {
  const { Item } = await ddb.send(new GetCommand({ TableName, Key: { PK: userPk(user.id), SK: documentSk(id) }, ConsistentRead: true }));
  return Item as ReceiptDocument | undefined;
}

async function settled(user: TestUser, id: string, timeoutMs = 90_000): Promise<{ doc: ReceiptDocument | undefined; ms: number }> {
  const start = Date.now();
  for (;;) {
    const doc = await getDoc(user, id);
    if ((doc && doc.status !== "uploaded" && doc.status !== "extracting") || Date.now() - start > timeoutMs) return { doc, ms: Date.now() - start };
    await sleep(1_000);
  }
}

async function loggedOutcome(id: string, since: number): Promise<Record<string, unknown> | undefined> {
  const { events = [] } = await logs.send(
    new FilterLogEventsCommand({ logGroupName: ExtractLogGroupName, startTime: since, filterPattern: `"${id}" "processed upload"` }),
  );
  const message = events.at(-1)?.message;
  return message ? (JSON.parse(message) as { message: { outcome: Record<string, unknown> } }).message.outcome : undefined;
}

const created: { id: string; key: string }[] = [];
const started = Date.now();
await withTestUsers(outputs, 1, async (user) => {
  try {
    // 1. The browser path: ask for a target, POST the image, the receipt gets read.
    const receipt = EVAL_RECEIPTS[0];
    if (!receipt) throw new Error("no eval receipts");
    const image = new Uint8Array(await readFile(path.join(imagesDir, `${receipt.id}.png`)));
    const { body } = await createUpload(user.accessToken, "PNG");
    const target = body.data?.createUpload;
    check("createUpload returns a presigned POST", !!target && target.url.startsWith("https://"), body.errors?.[0]?.message ?? "");
    if (!target) throw new Error("no upload target");
    created.push({ id: target.documentId, key: uploadKey(user.id, target.documentId, "png") });
    check(
      "the target's key is the user's own prefix and the server-chosen id",
      target.fields.some((f) => f.name === "key" && f.value === uploadKey(user.id, target.documentId, "png")),
    );

    const uploaded = await post(target, image, "image/png");
    check("S3 accepts the POST and answers the web origin (CORS)", uploaded.status === 204 && uploaded.allowOrigin === WEB_ORIGIN, `HTTP ${uploaded.status}, allow-origin ${uploaded.allowOrigin}`);
    const { doc, ms } = await settled(user, target.documentId);
    check("uploaded receipt → needs_review", doc?.status === "needs_review", `${doc?.status ?? "missing"} after ${ms} ms${doc?.status === "failed" ? `: ${doc.reason}` : ""}`);
    let outcome: Record<string, unknown> | undefined;
    for (let i = 0; i < 10 && !outcome; i++) {
      outcome = await loggedOutcome(target.documentId, started);
      if (!outcome) await sleep(2_000);
    }
    check("the extraction passed the Guardrail (image screened, text checked)", outcome?.kind === "needs_review" && Array.isArray(outcome.masked), JSON.stringify(outcome));

    // 2. The signed policy: S3 refuses anything the server did not sign for.
    const other = (await createUpload(user.accessToken, "JPEG")).body.data?.createUpload;
    if (!other) throw new Error("no second upload target");
    const otherKey = uploadKey(user.id, other.documentId, "jpeg");
    const tooLarge = await post(other, new Uint8Array(MAX_IMAGE_BYTES + 1), "image/jpeg");
    // Refused either way; "nothing was stored" below confirms it.
    check(
      "an image over 3.75 MB is refused",
      (tooLarge.status === 400 && tooLarge.text.includes("EntityTooLarge")) || tooLarge.reset,
      tooLarge.reset ? `connection closed by S3 (${tooLarge.text})` : `HTTP ${tooLarge.status}`,
    );
    const elsewhere = await post(other, image, "image/jpeg", { key: uploadKey("user_demo", other.documentId, "jpeg") });
    check("a key the server did not sign is refused", elsewhere.status === 403, `HTTP ${elsewhere.status}`);
    const wrongType = await post(other, image, "image/png", { "Content-Type": "image/png" });
    check("a content type the server did not sign is refused", wrongType.status === 403, `HTTP ${wrongType.status}`);
    check(
      "nothing was stored by the refused uploads",
      !(await stored(otherKey)) && !(await stored(uploadKey("user_demo", other.documentId, "jpeg"))) && (await getDoc(user, other.documentId)) === undefined,
    );
    created.push({ id: other.documentId, key: otherKey });

    const anonymous = await createUpload(null, "JPEG");
    check("createUpload without a token is refused", anonymous.status === 401, `HTTP ${anonymous.status}`);

    // 3. CORS: only the web app's origin may POST from a browser.
    const allowed = await preflight(WEB_ORIGIN);
    const foreign = await preflight("https://example.com");
    check("CORS preflight: web origin allowed, others refused", allowed.allowOrigin === WEB_ORIGIN && foreign.status === 403, `allowed ${allowed.status}, foreign ${foreign.status}`);

    // 4. The Guardrail screens the image (image filtering is a preview feature in this Region)...
    const screened = await bedrock.send(
      new ApplyGuardrailCommand({
        guardrailIdentifier: GuardrailId,
        guardrailVersion: GuardrailVersion,
        source: "INPUT",
        content: [{ image: { format: "png", source: { bytes: image } } }],
      }),
    );
    const imageCoverage = screened.guardrailCoverage?.images;
    check(
      "Guardrail evaluates the image and lets a receipt through",
      screened.action === "NONE" && imageCoverage?.guarded === 1 && imageCoverage.total === 1,
      `action ${screened.action}, images guarded ${imageCoverage?.guarded}/${imageCoverage?.total}`,
    );

    // ...and masks Thai phone numbers and national IDs and e-mail addresses in text.
    const text = "อู่ช่างเอก โทร 081-234-5678\nค่าแรง ลูกค้า 1-2345-67890-12-3 somchai@example.com\nน้ำมันเครื่อง 5W-30";
    const guarded = await bedrock.send(
      new ApplyGuardrailCommand({ guardrailIdentifier: GuardrailId, guardrailVersion: GuardrailVersion, source: "OUTPUT", content: [{ text: { text } }] }),
    );
    const sensitive = guarded.assessments?.[0]?.sensitiveInformationPolicy;
    const found = [
      ...(sensitive?.regexes ?? []).map((r) => `${r.name}=${r.match}`),
      ...(sensitive?.piiEntities ?? []).map((p) => `${p.type}=${p.match}`),
    ].sort();
    check(
      "Guardrail finds the phone number, national ID and e-mail",
      ["THAI_PHONE=081-234-5678", "THAI_NATIONAL_ID=1-2345-67890-12-3", "EMAIL=somchai@example.com"].every((f) => found.includes(f)),
      found.join(", "),
    );
    check("Guardrail leaves the part name alone", !found.some((f) => f.includes("5W-30")));
  } finally {
    for (const { id, key } of created) {
      await s3.send(new DeleteObjectCommand({ Bucket: UploadsBucketName, Key: key }));
      await ddb.send(new DeleteCommand({ TableName, Key: { PK: userPk(user.id), SK: documentSk(id) } }));
    }
    console.log(`cleaned up ${created.length} test document(s)`);
  }
});

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exitCode = failures === 0 ? 0 : 1;
