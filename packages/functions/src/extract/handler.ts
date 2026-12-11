import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { createDynamoDocuments, createS3Images } from "./adapters";
import { createBedrockExtractor } from "./bedrock";
import { createBedrockGuard } from "./guardrail";
import { processUpload, type Deps } from "./process";
import { uploadFromEvent } from "./upload";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

// Created once per execution environment and reused across invocations.
// Bounded below the function timeout so a slow model call is recorded as a failed attempt.
const bedrock = new BedrockRuntimeClient({ requestHandler: { requestTimeout: 45_000 } });
const deps: Deps = {
  documents: createDynamoDocuments(DynamoDBDocumentClient.from(new DynamoDBClient({})), env("TABLE_NAME")),
  images: createS3Images(new S3Client({}), env("BUCKET_NAME")),
  guard: createBedrockGuard(bedrock, { id: env("GUARDRAIL_ID"), version: env("GUARDRAIL_VERSION") }),
  extractor: createBedrockExtractor(bedrock, env("MODEL_ID")),
};

/** Signals Lambda to retry the invocation (async invocations are retried twice). */
export class RetryableExtractionError extends Error {
  override name = "RetryableExtractionError";
}

/** EventBridge target for "Object Created" events on the uploads bucket. */
export async function handler(event: unknown): Promise<void> {
  const upload = uploadFromEvent(event);
  if (!upload.ok) {
    // Retrying cannot fix a malformed event or a foreign key; log it and drop it.
    console.warn({ msg: "ignored event", problem: upload.error });
    return;
  }
  const outcome = await processUpload(upload.value, deps);
  // Logged as an object: with the JSON log format each field is queryable in Logs Insights
  // (e.g. `filter message.outcome.kind = "failed"`).
  console.info({ msg: "processed upload", documentId: upload.value.documentId, outcome });
  if (outcome.kind === "retry") throw new RetryableExtractionError(`attempt ${outcome.attempt - 1} failed: ${outcome.reason}`);
}
