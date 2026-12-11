import type { ReceiptData } from "./receipt";
import { err, ok, type Result } from "./result";

/**
 * Lifecycle of one uploaded receipt, modelled as a discriminated union so that
 * impossible states (e.g. a confirmed document without data) cannot be represented.
 *
 *   uploaded → extracting → needs_review → confirmed
 *                        ↘ failed (retryable or not)
 */
export type ReceiptDocument =
  | { status: "uploaded"; id: string; userId: string; imageKey: string; uploadedAt: string }
  | { status: "extracting"; id: string; userId: string; imageKey: string; uploadedAt: string; attempt: number }
  | {
      status: "needs_review";
      id: string;
      userId: string;
      imageKey: string;
      uploadedAt: string;
      extracted: ReceiptData;
    }
  | {
      status: "confirmed";
      id: string;
      userId: string;
      imageKey: string;
      uploadedAt: string;
      data: ReceiptData;
      confirmedAt: string;
    }
  | {
      status: "failed";
      id: string;
      userId: string;
      imageKey: string;
      uploadedAt: string;
      reason: string;
      retryable: boolean;
    };

export type DocumentStatus = ReceiptDocument["status"];

export type TransitionError =
  | { kind: "invalid_transition"; from: DocumentStatus; to: DocumentStatus }
  | { kind: "missing_required_field"; field: "service_date" | "mileage" };

export const MAX_EXTRACTION_ATTEMPTS = 3;

export function startExtraction(
  doc: ReceiptDocument,
): Result<Extract<ReceiptDocument, { status: "extracting" }>, TransitionError> {
  const base = { id: doc.id, userId: doc.userId, imageKey: doc.imageKey, uploadedAt: doc.uploadedAt };
  if (doc.status === "uploaded") return ok({ ...base, status: "extracting", attempt: 1 });
  if (doc.status === "failed" && doc.retryable) return ok({ ...base, status: "extracting", attempt: 1 });
  return err({ kind: "invalid_transition", from: doc.status, to: "extracting" });
}

export function completeExtraction(
  doc: ReceiptDocument,
  extracted: ReceiptData,
): Result<Extract<ReceiptDocument, { status: "needs_review" }>, TransitionError> {
  if (doc.status !== "extracting") {
    return err({ kind: "invalid_transition", from: doc.status, to: "needs_review" });
  }
  const { attempt: _attempt, ...rest } = doc;
  return ok({ ...rest, status: "needs_review", extracted });
}

/**
 * Record a failed attempt. Below the attempt limit the document stays `extracting` with the next
 * attempt number, so the caller retries. `permanent` failures (e.g. an unreadable image) skip
 * the remaining attempts, because retrying cannot change the outcome.
 */
export function failExtraction(
  doc: ReceiptDocument,
  reason: string,
  { permanent = false }: { permanent?: boolean } = {},
): Result<ReceiptDocument, TransitionError> {
  if (doc.status !== "extracting") {
    return err({ kind: "invalid_transition", from: doc.status, to: "failed" });
  }
  if (!permanent && doc.attempt < MAX_EXTRACTION_ATTEMPTS) return ok({ ...doc, attempt: doc.attempt + 1 });
  const { attempt: _attempt, ...rest } = doc;
  return ok({ ...rest, status: "failed", reason, retryable: false });
}

/**
 * The user reviews the model's output, optionally edits it, and confirms.
 * A reminder can only be derived from a confirmed date + mileage, so both are required here.
 */
export function confirmDocument(
  doc: ReceiptDocument,
  reviewed: ReceiptData,
  now: string,
): Result<Extract<ReceiptDocument, { status: "confirmed" }>, TransitionError> {
  if (doc.status !== "needs_review") {
    return err({ kind: "invalid_transition", from: doc.status, to: "confirmed" });
  }
  if (reviewed.service_date === null) return err({ kind: "missing_required_field", field: "service_date" });
  if (reviewed.mileage === null) return err({ kind: "missing_required_field", field: "mileage" });
  const { extracted: _extracted, ...rest } = doc;
  return ok({ ...rest, status: "confirmed", data: reviewed, confirmedAt: now });
}
