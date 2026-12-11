import { describe, expect, it } from "vitest";
import type { ReceiptDocument } from "./document";
import { receiptConfirmed, ReceiptConfirmedSchema, serviceRecordOf } from "./events";
import { reminderFor, reminderFromConfirmed } from "./reminder";

const confirmed: Extract<ReceiptDocument, { status: "confirmed" }> = {
  status: "confirmed",
  id: "doc_9",
  userId: "u1",
  imageKey: "k",
  uploadedAt: "2026-12-01T00:00:00.000Z",
  confirmedAt: "2026-12-01T00:05:00.000Z",
  data: { service_date: "2026-12-01", garage_name: "G", mileage: 40_000, total_amount: 900, items: [] },
};

describe("ReceiptConfirmed", () => {
  it("carries only what consumers need, and validates against its schema", () => {
    const event = receiptConfirmed(confirmed);
    expect(event).toEqual({
      version: 1,
      userId: "u1",
      documentId: "doc_9",
      serviceDate: "2026-12-01",
      mileage: 40_000,
      confirmedAt: "2026-12-01T00:05:00.000Z",
    });
    expect(ReceiptConfirmedSchema.parse(event)).toEqual(event);
  });

  it("is not raised for a document without date or mileage", () => {
    expect(receiptConfirmed({ ...confirmed, data: { ...confirmed.data, mileage: null } })).toBeNull();
    expect(receiptConfirmed({ ...confirmed, data: { ...confirmed.data, service_date: null } })).toBeNull();
  });

  it("leads to the same reminder as the document itself", () => {
    const event = receiptConfirmed(confirmed);
    if (!event) throw new Error("expected an event");
    expect(reminderFor(serviceRecordOf(event))).toEqual(reminderFromConfirmed(confirmed));
  });

  it("rejects an event from a newer, unknown version", () => {
    expect(ReceiptConfirmedSchema.safeParse({ ...receiptConfirmed(confirmed), version: 2 }).success).toBe(false);
  });
});
