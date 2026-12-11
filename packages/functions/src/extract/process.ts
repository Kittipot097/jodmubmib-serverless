import {
  completeExtraction,
  failExtraction,
  startExtraction,
  type ReceiptData,
  type ReceiptDocument,
  type Result,
} from "@jodmubmib/domain";
import type { ImageFormat, Upload } from "./upload";

type Uploaded = Extract<ReceiptDocument, { status: "uploaded" }>;
type Extracting = Extract<ReceiptDocument, { status: "extracting" }>;

/** The state a conditional write expects to find. */
export type Expected = { status: "uploaded" } | { status: "extracting"; attempt: number };

export interface DocumentRepo {
  /** Create the document unless it already exists. */
  createIfAbsent(doc: Uploaded): Promise<void>;
  get(userId: string, documentId: string): Promise<ReceiptDocument | null>;
  /** Replace the document only if it is still in `expected`. False when another writer got there first. */
  replaceIf(next: ReceiptDocument, expected: Expected): Promise<boolean>;
}

export type ReceiptImage = { bytes: Uint8Array; format: ImageFormat };

export type ImageProblem = { kind: "image_unavailable" | "image_too_large"; message: string };

export interface ImageSource {
  load(key: string, format: ImageFormat): Promise<Result<ReceiptImage, ImageProblem>>;
}

export type ExtractionProblem =
  /** Throttling, timeouts, 5xx: worth another attempt. */
  | { kind: "model_unavailable"; message: string }
  /** The request itself was rejected (bad image, no access): retrying cannot help. */
  | { kind: "model_rejected"; message: string }
  /** The model did not call the tool, or its arguments failed the schema. */
  | { kind: "invalid_output"; message: string };

export type Usage = { inputTokens: number; outputTokens: number };

export interface ReceiptExtractor {
  extract(image: ReceiptImage): Promise<Result<{ data: ReceiptData; usage: Usage }, ExtractionProblem>>;
}

export type Deps = { documents: DocumentRepo; images: ImageSource; extractor: ReceiptExtractor };

export type Outcome =
  | { kind: "needs_review"; attempt: number; usage: Usage }
  /** The attempt failed and another is allowed: the caller must signal failure so it is retried. */
  | { kind: "retry"; attempt: number; reason: string }
  | { kind: "failed"; reason: string }
  /** Nothing to do: a duplicate event, or another invocation owns the document. */
  | { kind: "skipped"; reason: string };

function isPermanent(problem: ImageProblem | ExtractionProblem): boolean {
  return problem.kind !== "model_unavailable" && problem.kind !== "invalid_output";
}

function value<T, E extends { kind: string }>(result: Result<T, E>): T {
  // Only used where the preceding status check makes the transition valid.
  if (!result.ok) throw new Error(`unexpected transition error: ${JSON.stringify(result.error)}`);
  return result.value;
}

/**
 * Handle one "object created" event for a receipt image.
 *
 * S3 delivers events at least once and Lambda retries failed invocations, so this runs safely
 * any number of times for the same upload: every write is conditional on the state it was
 * computed from, and a document that has moved on is left alone.
 */
export async function processUpload(upload: Upload, deps: Deps): Promise<Outcome> {
  const { userId, documentId, imageKey, uploadedAt } = upload;
  await deps.documents.createIfAbsent({ status: "uploaded", id: documentId, userId, imageKey, uploadedAt });

  const current = await deps.documents.get(userId, documentId);
  let doc: Extracting;
  if (current?.status === "uploaded") {
    doc = value(startExtraction(current));
    if (!(await deps.documents.replaceIf(doc, { status: "uploaded" }))) {
      return { kind: "skipped", reason: "another invocation started this document" };
    }
  } else if (current?.status === "extracting") {
    // A retry: the previous attempt recorded its failure and asked to run again.
    doc = current;
  } else {
    return { kind: "skipped", reason: `document is ${current ? current.status : "missing"}` };
  }
  const expected: Expected = { status: "extracting", attempt: doc.attempt };

  const image = await deps.images.load(imageKey, upload.format);
  const extracted = image.ok ? await deps.extractor.extract(image.value) : image;

  if (extracted.ok) {
    const done = value(completeExtraction(doc, extracted.value.data));
    if (!(await deps.documents.replaceIf(done, expected))) {
      return { kind: "skipped", reason: "document changed during extraction" };
    }
    return { kind: "needs_review", attempt: doc.attempt, usage: extracted.value.usage };
  }

  const reason = `${extracted.error.kind}: ${extracted.error.message}`;
  const next = value(failExtraction(doc, reason, { permanent: isPermanent(extracted.error) }));
  if (!(await deps.documents.replaceIf(next, expected))) {
    return { kind: "skipped", reason: "document changed during extraction" };
  }
  return next.status === "extracting" ? { kind: "retry", attempt: next.attempt, reason } : { kind: "failed", reason };
}
