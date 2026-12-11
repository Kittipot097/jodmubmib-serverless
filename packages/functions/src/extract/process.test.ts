import { err, MAX_EXTRACTION_ATTEMPTS, ok, type ReceiptData, type ReceiptDocument } from "@jodmubmib/domain";
import { describe, expect, it, vi } from "vitest";
import {
  processUpload,
  type Deps,
  type DocumentRepo,
  type ContentGuard,
  type ExtractionProblem,
  type ImageSource,
  type ReceiptExtractor,
} from "./process";
import type { Upload } from "./upload";

const upload: Upload = {
  userId: "u1",
  documentId: "d1",
  imageKey: "uploads/u1/d1.png",
  format: "png",
  uploadedAt: "2026-12-11T00:00:00.000Z",
};

const data: ReceiptData = {
  service_date: "2026-12-10",
  garage_name: "Demo Garage",
  mileage: 52_310,
  total_amount: 1_630,
  items: [{ category: "part", name: "Engine oil", qty: 1, unit_price: 1_250 }],
};

const usage = { inputTokens: 1_500, outputTokens: 200 };

/** In-memory repo with the same conditional semantics as the DynamoDB adapter. */
function memoryRepo(initial?: ReceiptDocument) {
  let stored: ReceiptDocument | null = initial ?? null;
  const repo: DocumentRepo = {
    async createIfAbsent(doc) {
      stored ??= doc;
    },
    async get() {
      return stored;
    },
    async replaceIf(next, expected) {
      if (stored?.status !== expected.status) return false;
      if (expected.status === "extracting" && stored.status === "extracting" && stored.attempt !== expected.attempt) return false;
      stored = next;
      return true;
    },
  };
  return { repo, current: () => stored };
}

/** Lets everything through unchanged. */
const guard: ContentGuard = { screenImage: async () => ok(undefined), redact: async (d) => ok({ data: d, masked: [] }) };

const images: ImageSource = { load: async (_key, format) => ok({ bytes: new Uint8Array([1]), format }) };

function extractorReturning(...results: Awaited<ReturnType<ReceiptExtractor["extract"]>>[]): ReceiptExtractor {
  const extract = vi.fn<ReceiptExtractor["extract"]>();
  for (const r of results) extract.mockResolvedValueOnce(r);
  return { extract };
}

const fail = (problem: ExtractionProblem) => err(problem);

describe("processUpload", () => {
  it("creates the document and stores the extraction for review", async () => {
    const store = memoryRepo();
    const deps: Deps = { documents: store.repo, images, guard, extractor: extractorReturning(ok({ data, usage })) };

    expect(await processUpload(upload, deps)).toEqual({ kind: "needs_review", attempt: 1, usage, masked: [] });
    expect(store.current()).toEqual({
      status: "needs_review",
      id: "d1",
      userId: "u1",
      imageKey: "uploads/u1/d1.png",
      uploadedAt: upload.uploadedAt,
      extracted: data,
    });
  });

  it("asks for a retry on a transient failure, then succeeds on the next attempt", async () => {
    const store = memoryRepo();
    const extractor = extractorReturning(
      fail({ kind: "model_unavailable", message: "ThrottlingException" }),
      ok({ data, usage }),
    );
    const deps: Deps = { documents: store.repo, images, guard, extractor };

    expect(await processUpload(upload, deps)).toMatchObject({ kind: "retry", attempt: 2 });
    expect(store.current()).toMatchObject({ status: "extracting", attempt: 2 });

    // Lambda redelivers the same event.
    expect(await processUpload(upload, deps)).toMatchObject({ kind: "needs_review", attempt: 2 });
  });

  it("also retries when the model output fails the schema", async () => {
    const store = memoryRepo();
    const extractor = extractorReturning(fail({ kind: "invalid_output", message: "mileage: expected number" }));
    expect(await processUpload(upload, { documents: store.repo, images, guard, extractor })).toMatchObject({ kind: "retry" });
  });

  it(`gives up after ${MAX_EXTRACTION_ATTEMPTS} attempts`, async () => {
    const store = memoryRepo();
    const problem = fail({ kind: "model_unavailable", message: "timeout" });
    const deps: Deps = { documents: store.repo, images, guard, extractor: extractorReturning(problem, problem, problem) };

    for (let attempt = 1; attempt < MAX_EXTRACTION_ATTEMPTS; attempt++) {
      expect(await processUpload(upload, deps)).toMatchObject({ kind: "retry" });
    }
    expect(await processUpload(upload, deps)).toEqual({ kind: "failed", reason: "model_unavailable: timeout" });
    expect(store.current()).toMatchObject({ status: "failed", retryable: false });
  });

  it("fails at once when retrying cannot help", async () => {
    const store = memoryRepo();
    const extractor = extractorReturning(fail({ kind: "model_rejected", message: "ValidationException: bad image" }));
    expect(await processUpload(upload, { documents: store.repo, images, guard, extractor })).toMatchObject({ kind: "failed" });
  });

  it("fails at once when the image cannot be loaded, without calling the model", async () => {
    const store = memoryRepo();
    const extractor = extractorReturning();
    const tooLarge: ImageSource = { load: async () => err({ kind: "image_too_large", message: "5 MB" }) };

    expect(await processUpload(upload, { documents: store.repo, images: tooLarge, guard, extractor })).toEqual({
      kind: "failed",
      reason: "image_too_large: 5 MB",
    });
    expect(extractor.extract).not.toHaveBeenCalled();
  });

  it.each<[string, ReceiptDocument]>([
    ["needs_review", { status: "needs_review", id: "d1", userId: "u1", imageKey: upload.imageKey, uploadedAt: upload.uploadedAt, extracted: data }],
    ["confirmed", { status: "confirmed", id: "d1", userId: "u1", imageKey: upload.imageKey, uploadedAt: upload.uploadedAt, data, confirmedAt: "x" }],
    ["failed", { status: "failed", id: "d1", userId: "u1", imageKey: upload.imageKey, uploadedAt: upload.uploadedAt, reason: "x", retryable: false }],
  ])("ignores a duplicate event for a document that is already %s", async (_status, existing) => {
    const store = memoryRepo(existing);
    const extractor = extractorReturning();
    expect(await processUpload(upload, { documents: store.repo, images, guard, extractor })).toMatchObject({ kind: "skipped" });
    expect(store.current()).toBe(existing);
    expect(extractor.extract).not.toHaveBeenCalled();
  });

  it("skips when the document is missing after the create (deleted in between)", async () => {
    const repo: DocumentRepo = { createIfAbsent: async () => undefined, get: async () => null, replaceIf: async () => false };
    expect(await processUpload(upload, { documents: repo, images, guard, extractor: extractorReturning() })).toEqual({
      kind: "skipped",
      reason: "document is missing",
    });
  });

  it("lets only one of two concurrent invocations start the extraction", async () => {
    const store = memoryRepo();
    // The other invocation wins the uploaded → extracting write between our read and our write.
    const racing: DocumentRepo = { ...store.repo, replaceIf: async () => false };
    const extractor = extractorReturning();
    expect(await processUpload(upload, { documents: racing, images, guard, extractor })).toEqual({
      kind: "skipped",
      reason: "another invocation started this document",
    });
    expect(extractor.extract).not.toHaveBeenCalled();
  });

  it.each([
    ["success", ok({ data, usage })],
    ["failure", fail({ kind: "model_unavailable", message: "timeout" })],
  ] as const)("does not overwrite a document that changed during extraction (%s)", async (_case, result) => {
    const store = memoryRepo();
    let writes = 0;
    // The first conditional write (start) succeeds, the second finds the document changed.
    const repo: DocumentRepo = { ...store.repo, replaceIf: async (next, exp) => writes++ === 0 && store.repo.replaceIf(next, exp) };
    expect(await processUpload(upload, { documents: repo, images, guard, extractor: extractorReturning(result) })).toEqual({
      kind: "skipped",
      reason: "document changed during extraction",
    });
    expect(store.current()).toMatchObject({ status: "extracting", attempt: 1 });
  });

  describe("with the Guardrail", () => {
    it("fails at once when the image is refused, without calling the model", async () => {
      const store = memoryRepo();
      const extractor = extractorReturning();
      const refusing: ContentGuard = { ...guard, screenImage: async () => err({ kind: "blocked", message: "VIOLENCE" }) };

      expect(await processUpload(upload, { documents: store.repo, images, guard: refusing, extractor })).toEqual({
        kind: "failed",
        reason: "blocked: VIOLENCE",
      });
      expect(store.current()).toMatchObject({ status: "failed", retryable: false });
      expect(extractor.extract).not.toHaveBeenCalled();
    });

    it("stores the redacted data, not what the model returned", async () => {
      const store = memoryRepo();
      const redacted = { ...data, garage_name: "Demo Garage {THAI_PHONE}" };
      const masking: ContentGuard = { ...guard, redact: async () => ok({ data: redacted, masked: ["THAI_PHONE"] }) };

      expect(await processUpload(upload, { documents: store.repo, images, guard: masking, extractor: extractorReturning(ok({ data, usage })) })).toEqual({
        kind: "needs_review",
        attempt: 1,
        usage,
        masked: ["THAI_PHONE"],
      });
      expect(store.current()).toMatchObject({ status: "needs_review", extracted: redacted });
    });

    it("retries when the Guardrail is throttled", async () => {
      const store = memoryRepo();
      const throttled: ContentGuard = { ...guard, redact: async () => err({ kind: "model_unavailable", message: "ThrottlingException" }) };
      expect(
        await processUpload(upload, { documents: store.repo, images, guard: throttled, extractor: extractorReturning(ok({ data, usage })) }),
      ).toMatchObject({ kind: "retry", attempt: 2 });
    });
  });
});
