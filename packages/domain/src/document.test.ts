import { describe, expect, it } from "vitest";
import {
  completeExtraction,
  confirmDocument,
  failExtraction,
  MAX_EXTRACTION_ATTEMPTS,
  startExtraction,
  type ReceiptDocument,
} from "./document";
import type { ReceiptData } from "./receipt";

const base = { id: "d1", userId: "u1", imageKey: "k", uploadedAt: "2026-12-01T00:00:00.000Z" };
const uploaded: ReceiptDocument = { ...base, status: "uploaded" };
const data: ReceiptData = {
  service_date: "2026-12-01",
  garage_name: "G",
  mileage: 10_000,
  total_amount: 100,
  items: [],
};

function unwrap<T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.error)}`);
  return r.value;
}

describe("document lifecycle", () => {
  it("walks the happy path uploaded → extracting → needs_review → confirmed", () => {
    const extracting = unwrap(startExtraction(uploaded));
    expect(extracting).toMatchObject({ status: "extracting", attempt: 1 });

    const review = unwrap(completeExtraction(extracting, data));
    expect(review.status).toBe("needs_review");
    expect(review).not.toHaveProperty("attempt");

    const confirmed = unwrap(confirmDocument(review, data, "2026-12-01T01:00:00.000Z"));
    expect(confirmed).toMatchObject({ status: "confirmed", confirmedAt: "2026-12-01T01:00:00.000Z" });
    expect(confirmed).not.toHaveProperty("extracted");
  });

  it("retries extraction until the attempt limit, then fails permanently", () => {
    let doc: ReceiptDocument = unwrap(startExtraction(uploaded));
    for (let i = 1; i < MAX_EXTRACTION_ATTEMPTS; i++) {
      doc = unwrap(failExtraction(doc, "timeout"));
      expect(doc).toMatchObject({ status: "extracting", attempt: i + 1 });
    }
    doc = unwrap(failExtraction(doc, "timeout"));
    expect(doc).toMatchObject({ status: "failed", reason: "timeout", retryable: false });
    expect(startExtraction(doc)).toEqual({
      ok: false,
      error: { kind: "invalid_transition", from: "failed", to: "extracting" },
    });
  });

  it("fails at once on a permanent error", () => {
    const extracting = unwrap(startExtraction(uploaded));
    expect(unwrap(failExtraction(extracting, "unsupported image", { permanent: true }))).toMatchObject({
      status: "failed",
      reason: "unsupported image",
      retryable: false,
    });
  });

  it("allows restarting a retryable failure", () => {
    const failed: ReceiptDocument = { ...base, status: "failed", reason: "throttled", retryable: true };
    expect(unwrap(startExtraction(failed)).attempt).toBe(1);
  });

  it("rejects transitions from the wrong state", () => {
    expect(completeExtraction(uploaded, data).ok).toBe(false);
    expect(failExtraction(uploaded, "x").ok).toBe(false);
    expect(confirmDocument(uploaded, data, "now")).toEqual({
      ok: false,
      error: { kind: "invalid_transition", from: "uploaded", to: "confirmed" },
    });
  });

  it("refuses to confirm without the fields a reminder depends on", () => {
    const review = unwrap(completeExtraction(unwrap(startExtraction(uploaded)), data));
    expect(confirmDocument(review, { ...data, mileage: null }, "now")).toEqual({
      ok: false,
      error: { kind: "missing_required_field", field: "mileage" },
    });
    expect(confirmDocument(review, { ...data, service_date: null }, "now")).toEqual({
      ok: false,
      error: { kind: "missing_required_field", field: "service_date" },
    });
  });
});
