import { describe, expect, it } from "vitest";
import type { ReceiptDocument } from "./document";
import { nextReminder, reminderFor, reminderFromConfirmed, reminderIdFor, reminderStatus, REMINDER_INTERVAL_KM } from "./reminder";

const confirmed: Extract<ReceiptDocument, { status: "confirmed" }> = {
  status: "confirmed",
  id: "doc_9",
  userId: "u1",
  imageKey: "k",
  uploadedAt: "2026-12-01T00:00:00.000Z",
  confirmedAt: "2026-12-01T00:05:00.000Z",
  data: { service_date: "2026-12-01", garage_name: null, mileage: 40_000, total_amount: null, items: [] },
};

describe("reminderFromConfirmed", () => {
  it("schedules the next service one interval after the recorded mileage", () => {
    expect(reminderFromConfirmed(confirmed)).toEqual({
      id: "reminder:doc_9",
      userId: "u1",
      sourceDocumentId: "doc_9",
      dueMileage: 40_000 + REMINDER_INTERVAL_KM,
      lastServiceDate: "2026-12-01",
    });
  });

  it("is deterministic, so replaying the same event yields the same idempotency key", () => {
    expect(reminderFromConfirmed(confirmed)?.id).toBe(reminderFromConfirmed(confirmed)?.id);
    expect(reminderIdFor("doc_9")).toBe("reminder:doc_9");
  });

  it("returns null if mileage or date is missing", () => {
    expect(reminderFromConfirmed({ ...confirmed, data: { ...confirmed.data, mileage: null } })).toBeNull();
    expect(reminderFromConfirmed({ ...confirmed, data: { ...confirmed.data, service_date: null } })).toBeNull();
  });
});

describe("reminderFor", () => {
  it("matches the reminder derived from the confirmed document", () => {
    expect(reminderFor({ userId: "u1", documentId: "doc_9", serviceDate: "2026-12-01", mileage: 40_000 })).toEqual(
      reminderFromConfirmed(confirmed),
    );
  });
});

describe("nextReminder", () => {
  const at = (documentId: string, mileage: number) => reminderFor({ userId: "u1", documentId, serviceDate: "2026-01-01", mileage });

  it("picks the highest due mileage, whatever the order the receipts arrived in", () => {
    expect(nextReminder([at("a", 30_000), at("b", 52_000), at("c", 41_000)])?.sourceDocumentId).toBe("b");
  });

  it("is null without reminders", () => {
    expect(nextReminder([])).toBeNull();
  });
});

describe("reminderStatus", () => {
  const reminder = reminderFromConfirmed(confirmed);
  if (!reminder) throw new Error("fixture must produce a reminder");

  it.each([
    [45_000, { kind: "ok", kmRemaining: 5_000 }],
    [49_000, { kind: "due_soon", kmRemaining: 1_000 }],
    [50_000, { kind: "due_soon", kmRemaining: 0 }],
    [50_250, { kind: "overdue", kmOver: 250 }],
  ])("at %i km → %o", (current, expected) => {
    expect(reminderStatus(reminder, current)).toEqual(expected);
  });
});
