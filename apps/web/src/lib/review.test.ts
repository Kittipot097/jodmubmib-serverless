import { describe, expect, it } from "vitest";
import type { ReceiptDocument } from "@jodmubmib/domain";
import { createInMemoryStores, type DocumentStore } from "./document-store";
import { confirmReview, parseReviewInput, type ReviewInput } from "./review";

const NOW = new Date("2026-12-03T10:00:00.000Z");
const needsReview: ReceiptDocument = {
  status: "needs_review",
  id: "d1",
  userId: "u1",
  imageKey: "k",
  uploadedAt: "2026-12-01T00:00:00.000Z",
  extracted: {
    service_date: "2026-12-01",
    garage_name: null,
    mileage: 40000,
    total_amount: 500,
    items: [{ category: "part", name: "Oil filter", qty: 1, unit_price: 250 }],
  },
};
const input: ReviewInput = { service_date: "2026-12-01", garage_name: " ", mileage: "40,100", total_amount: "500" };

describe("parseReviewInput", () => {
  it("normalises blanks to null and strips thousands separators", () => {
    const r = parseReviewInput(input, []);
    expect(r).toEqual({
      ok: true,
      value: { service_date: "2026-12-01", garage_name: null, mileage: 40100, total_amount: 500, items: [] },
    });
  });

  it("reports non-numeric values per field", () => {
    const r = parseReviewInput({ ...input, mileage: "abc", total_amount: "x" }, []);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.error.fieldErrors).sort()).toEqual(["mileage", "total_amount"]);
  });

  it("maps schema violations back to form fields", () => {
    const r = parseReviewInput({ ...input, service_date: "1/12/2026", mileage: "-5" }, []);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.fieldErrors.service_date).toMatch(/YYYY-MM-DD/);
      expect(r.error.fieldErrors.mileage).toMatch(/whole number/);
    }
  });
});

describe("confirmReview", () => {
  it("confirms, persists, and keeps the extracted line items", async () => {
    const store = createInMemoryStores([needsReview])("u1");
    const r = await confirmReview(store, "d1", input, NOW);
    expect(r.ok).toBe(true);
    const saved = await store.get("d1");
    expect(saved).toMatchObject({ status: "confirmed", confirmedAt: NOW.toISOString() });
    if (saved?.status === "confirmed") expect(saved.data.items).toHaveLength(1);
  });

  it("does not leak another user's document", async () => {
    const store = createInMemoryStores([needsReview])("someone-else");
    expect(await confirmReview(store, "d1", input, NOW)).toEqual({
      ok: false,
      error: { kind: "not_found" },
    });
  });

  it("rejects a second confirmation", async () => {
    const store = createInMemoryStores([needsReview])("u1");
    await confirmReview(store, "d1", input, NOW);
    const again = await confirmReview(store, "d1", input, NOW);
    expect(again).toEqual({ ok: false, error: { kind: "invalid_transition", from: "confirmed", to: "confirmed" } });
  });

  it("requires mileage before confirming", async () => {
    const store = createInMemoryStores([needsReview])("u1");
    const r = await confirmReview(store, "d1", { ...input, mileage: "" }, NOW);
    expect(r).toEqual({ ok: false, error: { kind: "missing_required_field", field: "mileage" } });
    expect((await store.get("d1"))?.status).toBe("needs_review");
  });

  it("lists only the caller's documents, newest first", async () => {
    const older: ReceiptDocument = { ...needsReview, id: "d0", uploadedAt: "2026-11-01T00:00:00.000Z" };
    const other: ReceiptDocument = { ...needsReview, id: "dx", userId: "u2" };
    const store = createInMemoryStores([older, needsReview, other])("u1");
    expect((await store.list()).map((d) => d.id)).toEqual(["d1", "d0"]);
  });

  it("reports a conflict when another request confirmed the receipt between read and write", async () => {
    // The read sees needs_review, but the conditional write fails: a lost race.
    const racing: DocumentStore = {
      list: async () => [needsReview],
      get: async () => needsReview,
      saveConfirmation: async () => ({ ok: false, error: { kind: "conflict" } }),
      nextReminder: async () => null,
      createUpload: async () => ({ ok: false, error: { kind: "uploads_unavailable" } }),
    };
    expect(await confirmReview(racing, "d1", input, NOW)).toEqual({ ok: false, error: { kind: "conflict" } });
  });
});

describe("in-memory saveConfirmation", () => {
  it("refuses to overwrite a document that is no longer needs_review, like the DynamoDB condition", async () => {
    const store = createInMemoryStores([needsReview])("u1");
    const r = await confirmReview(store, "d1", input, NOW);
    if (!r.ok) throw new Error("first confirm should succeed");
    expect(await store.saveConfirmation(r.value)).toEqual({ ok: false, error: { kind: "conflict" } });
    expect(await store.saveConfirmation({ ...r.value, userId: "u2" })).toEqual({ ok: false, error: { kind: "conflict" } });
  });
});

describe("in-memory nextReminder", () => {
  it("follows the confirmed receipt with the highest mileage, per user", async () => {
    const stores = createInMemoryStores([needsReview, { ...needsReview, id: "d2", userId: "u2" }]);
    const store = stores("u1");
    expect(await store.nextReminder()).toBeNull();

    const r = await confirmReview(store, "d1", input, NOW);
    if (!r.ok) throw new Error("confirm should succeed");
    expect(await store.nextReminder()).toMatchObject({ sourceDocumentId: "d1", dueMileage: 50_100 });
    expect(await stores("u2").nextReminder()).toBeNull();
  });
});
