import { describe, expect, it, vi } from "vitest";
import {
  CONFIRM_DOCUMENT,
  CREATE_UPLOAD,
  GET_DOCUMENT,
  LIST_DOCUMENTS,
  NEXT_REMINDER,
  createAppSyncStore,
  type GraphqlTransport,
} from "./appsync-store";
import { createInMemoryStore } from "./document-store";
import type { ConfirmedDocument } from "./document-store";

const gqlData = {
  serviceDate: "2026-11-28",
  garageName: null,
  mileage: 52_310,
  totalAmount: 3_400,
  items: [{ category: "PART", name: "Front brake pads", qty: 1, unitPrice: 2_600 }],
};
const domainData = {
  service_date: "2026-11-28",
  garage_name: null,
  mileage: 52_310,
  total_amount: 3_400,
  items: [{ category: "part", name: "Front brake pads", qty: 1, unit_price: 2_600 }],
} as const;
const base = { id: "doc_02", imageKey: "uploads/user_demo/doc_02.jpg", uploadedAt: "2026-11-28T09:40:00.000Z" };

/** A transport that answers each operation with the next queued response. */
function fakeTransport(...responses: Awaited<ReturnType<GraphqlTransport>>[]) {
  const send = vi.fn<GraphqlTransport>();
  for (const r of responses) send.mockResolvedValueOnce(r);
  return send;
}

describe("AppSync store", () => {
  it("maps every GraphQL document type to the domain union, adding the caller's user id", async () => {
    const send = fakeTransport({
      data: {
        documents: {
          items: [
            { __typename: "UploadedDocument", ...base, id: "a" },
            { __typename: "ExtractingDocument", ...base, id: "b", attempt: 2 },
            { __typename: "NeedsReviewDocument", ...base, id: "c", extracted: gqlData },
            { __typename: "ConfirmedDocument", ...base, id: "d", data: gqlData, confirmedAt: "2026-12-07T00:00:00.000Z" },
            { __typename: "FailedDocument", ...base, id: "e", reason: "unreadable", retryable: false },
          ],
          nextToken: null,
        },
      },
    });
    const docs = await createAppSyncStore(send).list("user_demo");

    expect(send).toHaveBeenCalledWith(LIST_DOCUMENTS, { userId: "user_demo", nextToken: null });
    expect(docs.map((d) => d.status)).toEqual(["uploaded", "extracting", "needs_review", "confirmed", "failed"]);
    expect(docs.every((d) => d.userId === "user_demo")).toBe(true);
    expect(docs[2]).toMatchObject({ status: "needs_review", extracted: domainData });
  });

  it("follows nextToken until the last page", async () => {
    const send = fakeTransport(
      { data: { documents: { items: [{ __typename: "UploadedDocument", ...base, id: "a" }], nextToken: "t1" } } },
      { data: { documents: { items: [{ __typename: "UploadedDocument", ...base, id: "b" }], nextToken: null } } },
    );
    const docs = await createAppSyncStore(send).list("u1");
    expect(docs.map((d) => d.id)).toEqual(["a", "b"]);
    expect(send).toHaveBeenLastCalledWith(LIST_DOCUMENTS, { userId: "u1", nextToken: "t1" });
  });

  it("returns null for a document that does not exist for this user", async () => {
    const send = fakeTransport({ data: { document: null } });
    expect(await createAppSyncStore(send).get("u1", "doc_02")).toBeNull();
    expect(send).toHaveBeenCalledWith(GET_DOCUMENT, { userId: "u1", id: "doc_02" });
  });

  it("rejects a response that breaks the contract instead of passing it on", async () => {
    const send = fakeTransport({
      data: { document: { __typename: "NeedsReviewDocument", ...base, extracted: { ...gqlData, mileage: -1 } } },
    });
    await expect(createAppSyncStore(send).get("u1", "doc_02")).rejects.toThrow(/does not match the contract/);
  });

  it("surfaces GraphQL errors as exceptions", async () => {
    const send = fakeTransport({ errors: [{ message: "boom", errorType: "DynamoDB:ProvisionedThroughputExceededException" }] });
    await expect(createAppSyncStore(send).get("u1", "doc_02")).rejects.toThrow(/GetDocument failed/);
  });

  describe("saveConfirmation", () => {
    const confirmed: ConfirmedDocument = {
      ...base,
      userId: "u1",
      status: "confirmed",
      data: { ...domainData, items: [...domainData.items] },
      confirmedAt: "2026-12-07T00:00:00.000Z",
    };

    it("sends the reviewed data in the API's shape and returns the stored document", async () => {
      const send = fakeTransport({
        data: { confirmDocument: { __typename: "ConfirmedDocument", ...base, data: gqlData, confirmedAt: "2026-12-07T00:00:05.000Z" } },
      });
      const result = await createAppSyncStore(send).saveConfirmation(confirmed);

      expect(send).toHaveBeenCalledWith(CONFIRM_DOCUMENT, { userId: "u1", id: "doc_02", data: gqlData });
      // confirmedAt is the server's clock, not ours.
      expect(result).toEqual({ ok: true, value: { ...confirmed, confirmedAt: "2026-12-07T00:00:05.000Z" } });
    });

    it("reports a lost race as a conflict", async () => {
      const send = fakeTransport({
        data: null,
        errors: [{ message: "Receipt does not exist or is not waiting for review", errorType: "InvalidTransition" }],
      });
      expect(await createAppSyncStore(send).saveConfirmation(confirmed)).toEqual({ ok: false, error: { kind: "conflict" } });
    });
  });

  it("reads the stored next reminder", async () => {
    const send = fakeTransport({ data: { nextReminder: { sourceDocumentId: "doc_02", dueMileage: 62_310, lastServiceDate: "2026-11-28" } } });
    expect(await createAppSyncStore(send).nextReminder("user_demo")).toEqual({
      id: "reminder:doc_02",
      userId: "user_demo",
      sourceDocumentId: "doc_02",
      dueMileage: 62_310,
      lastServiceDate: "2026-11-28",
    });
    expect(send).toHaveBeenCalledWith(NEXT_REMINDER, { userId: "user_demo" });
  });

  it("returns null before the first reminder, and rejects a malformed one", async () => {
    expect(await createAppSyncStore(fakeTransport({ data: { nextReminder: null } })).nextReminder("u")).toBeNull();
    const bad = fakeTransport({ data: { nextReminder: { sourceDocumentId: "d", dueMileage: -5, lastServiceDate: "x" } } });
    await expect(createAppSyncStore(bad).nextReminder("u")).rejects.toThrow();
  });
});

describe("uploads", () => {
  const target = {
    documentId: "01KC5Z3V2WJ8Q6Y1T0N4R9M7HX",
    url: "https://bucket.s3.ap-southeast-1.amazonaws.com/",
    fields: [{ name: "key", value: "uploads/user_demo/01KC5Z3V2WJ8Q6Y1T0N4R9M7HX.jpg" }],
    expiresAt: "2026-12-11T10:05:00.000Z",
  };

  it("asks AppSync for an upload target and parses it", async () => {
    const send = fakeTransport({ data: { createUpload: target } });
    expect(await createAppSyncStore(send).createUpload("user_demo", "JPEG")).toEqual({ ok: true, value: target });
    expect(send).toHaveBeenCalledWith(CREATE_UPLOAD, { userId: "user_demo", imageType: "JPEG" });
  });

  it("refuses an upload URL that is not HTTPS", async () => {
    const send = fakeTransport({ data: { createUpload: { ...target, url: "http://bucket/" } } });
    await expect(createAppSyncStore(send).createUpload("user_demo", "JPEG")).rejects.toThrow();
  });

  it("surfaces resolver errors", async () => {
    const send = fakeTransport({ errors: [{ message: "userId: invalid", errorType: "BadRequest" }] });
    await expect(createAppSyncStore(send).createUpload("bad id", "PNG")).rejects.toThrow(/BadRequest/);
  });

  it("is unavailable in memory, where there is no bucket", async () => {
    expect(await createInMemoryStore([]).createUpload("u", "JPEG")).toEqual({ ok: false, error: { kind: "uploads_unavailable" } });
  });
});
