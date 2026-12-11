import { describe, expect, it } from "vitest";
import type { ReceiptDocument } from "./document";
import { reminderFor } from "./reminder";
import { documentSk, fromDocumentItem, reminderSk, toDocumentItem, toReminderItem, userPk } from "./table";

describe("table keys", () => {
  it("builds keys from docs/data-model.md", () => {
    expect(userPk("u1")).toBe("USER#u1");
    expect(documentSk("doc_01")).toBe("DOC#doc_01");
    expect(reminderSk(62_310, "doc_01")).toBe("REMINDER#000062310#doc_01");
  });

  it("orders reminder keys by due mileage, not by upload order", () => {
    // An older receipt uploaded later (doc_b) must not become the "next" reminder.
    const keys = [reminderSk(62_310, "doc_a"), reminderSk(9_500, "doc_b"), reminderSk(120_000, "doc_c")];
    expect(keys.sort()).toEqual([reminderSk(9_500, "doc_b"), reminderSk(62_310, "doc_a"), reminderSk(120_000, "doc_c")]);
  });

  it.each([-1, 1.5, 1_000_000_000])("rejects a due mileage of %d", (mileage) => {
    expect(() => reminderSk(mileage, "d")).toThrow("dueMileage out of range");
  });

  it("builds a reminder item from the domain reminder", () => {
    const reminder = reminderFor({ userId: "u1", documentId: "doc_9", serviceDate: "2026-12-01", mileage: 40_000 });
    expect(toReminderItem(reminder)).toEqual({ ...reminder, PK: "USER#u1", SK: "REMINDER#000050000#doc_9", entity: "Reminder" });
  });

  it("round-trips a document through its item", () => {
    const doc: ReceiptDocument = {
      status: "uploaded",
      id: "doc_x",
      userId: "user_demo",
      imageKey: "uploads/user_demo/doc_x.jpg",
      uploadedAt: "2026-12-01T00:00:00.000Z",
    };
    const item = toDocumentItem(doc);
    expect(item).toEqual({ ...doc, PK: "USER#user_demo", SK: "DOC#doc_x", entity: "Document" });
    expect(fromDocumentItem(item)).toEqual(doc);
  });
});
