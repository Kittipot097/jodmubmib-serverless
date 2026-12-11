import { GetObjectCommand } from "@aws-sdk/client-s3";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import type { ReceiptDocument } from "@jodmubmib/domain";
import { describe, expect, it, vi } from "vitest";
import { createDynamoDocuments, createS3Images } from "./adapters";
import { MAX_IMAGE_BYTES } from "./upload";

const uploaded: Extract<ReceiptDocument, { status: "uploaded" }> = {
  status: "uploaded",
  id: "d1",
  userId: "u1",
  imageKey: "uploads/u1/d1.png",
  uploadedAt: "2026-12-11T00:00:00.000Z",
};
const extracting: ReceiptDocument = { ...uploaded, status: "extracting", attempt: 2 };

function named(name: string): Error {
  return Object.assign(new Error(name), { name });
}

describe("createDynamoDocuments", () => {
  it("creates a document only if its key is free, and tolerates a duplicate", async () => {
    const send = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(named("ConditionalCheckFailedException"));
    const repo = createDynamoDocuments({ send }, "T");

    await repo.createIfAbsent(uploaded);
    await repo.createIfAbsent(uploaded);

    const put = send.mock.calls[0]?.[0];
    expect(put).toBeInstanceOf(PutCommand);
    expect(put.input).toEqual({
      TableName: "T",
      Item: { ...uploaded, PK: "USER#u1", SK: "DOC#d1", entity: "Document" },
      ConditionExpression: "attribute_not_exists(PK)",
    });
  });

  it("rethrows other errors", async () => {
    const repo = createDynamoDocuments({ send: vi.fn().mockRejectedValue(named("ProvisionedThroughputExceededException")) }, "T");
    await expect(repo.createIfAbsent(uploaded)).rejects.toThrow("ProvisionedThroughputExceededException");
    await expect(repo.replaceIf(extracting, { status: "uploaded" })).rejects.toThrow();
  });

  it("reads with strong consistency and strips the storage attributes", async () => {
    const send = vi.fn().mockResolvedValueOnce({ Item: { ...uploaded, PK: "USER#u1", SK: "DOC#d1", entity: "Document" } }).mockResolvedValueOnce({});
    const repo = createDynamoDocuments({ send }, "T");

    expect(await repo.get("u1", "d1")).toEqual(uploaded);
    expect(await repo.get("u1", "missing")).toBeNull();
    const get = send.mock.calls[0]?.[0];
    expect(get).toBeInstanceOf(GetCommand);
    expect(get.input).toEqual({ TableName: "T", Key: { PK: "USER#u1", SK: "DOC#d1" }, ConsistentRead: true });
  });

  it("conditions a replace on the expected status", async () => {
    const send = vi.fn().mockResolvedValue({});
    expect(await createDynamoDocuments({ send }, "T").replaceIf(extracting, { status: "uploaded" })).toBe(true);
    expect(send.mock.calls[0]?.[0].input).toMatchObject({
      ConditionExpression: "#status = :status",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":status": "uploaded" },
    });
  });

  it("also conditions on the attempt while extracting, and reports a lost race", async () => {
    const send = vi.fn().mockRejectedValue(named("ConditionalCheckFailedException"));
    const next: ReceiptDocument = { ...uploaded, status: "failed", reason: "x", retryable: false };
    expect(await createDynamoDocuments({ send }, "T").replaceIf(next, { status: "extracting", attempt: 2 })).toBe(false);
    expect(send.mock.calls[0]?.[0].input).toMatchObject({
      Item: { status: "failed", PK: "USER#u1" },
      ConditionExpression: "#status = :status AND #attempt = :attempt",
      ExpressionAttributeNames: { "#status": "status", "#attempt": "attempt" },
      ExpressionAttributeValues: { ":status": "extracting", ":attempt": 2 },
    });
  });
});

describe("createS3Images", () => {
  const body = (bytes: number[]) => ({
    transformToByteArray: async () => new Uint8Array(bytes),
    transformToWebStream: () => new ReadableStream(),
  });

  it("loads the image bytes", async () => {
    const send = vi.fn().mockResolvedValue({ ContentLength: 3, Body: body([1, 2, 3]) });
    expect(await createS3Images({ send }, "B").load("uploads/u/d.png", "png")).toEqual({
      ok: true,
      value: { bytes: new Uint8Array([1, 2, 3]), format: "png" },
    });
    const get = send.mock.calls[0]?.[0];
    expect(get).toBeInstanceOf(GetObjectCommand);
    expect(get.input).toEqual({ Bucket: "B", Key: "uploads/u/d.png" });
  });

  it("refuses images Bedrock would reject for size", async () => {
    const send = vi.fn().mockResolvedValue({ ContentLength: MAX_IMAGE_BYTES + 1, Body: body([]) });
    expect(await createS3Images({ send }, "B").load("k", "jpeg")).toMatchObject({ ok: false, error: { kind: "image_too_large" } });
  });

  it("reports a missing object or body", async () => {
    const missing = vi.fn().mockRejectedValue(named("NoSuchKey"));
    expect(await createS3Images({ send: missing }, "B").load("k", "png")).toMatchObject({ ok: false, error: { kind: "image_unavailable" } });
    const empty = vi.fn().mockResolvedValue({ ContentLength: 0 });
    expect(await createS3Images({ send: empty }, "B").load("k", "png")).toMatchObject({ ok: false, error: { kind: "image_unavailable" } });
  });

  it("rethrows other S3 errors so the invocation is retried", async () => {
    const send = vi.fn().mockRejectedValue(named("SlowDown"));
    await expect(createS3Images({ send }, "B").load("k", "png")).rejects.toThrow("SlowDown");
  });
});
