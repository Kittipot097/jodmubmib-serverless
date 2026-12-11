import { describe, expect, it } from "vitest";
import type { ReceiptDocument } from "./document";
import { documentSk, fromDocumentItem, reminderSk, toDocumentItem, userPk } from "./table";

describe("table keys", () => {
  it("builds keys from docs/data-model.md", () => {
    expect(userPk("u1")).toBe("USER#u1");
    expect(documentSk("doc_01")).toBe("DOC#doc_01");
    expect(reminderSk("doc_01")).toBe("REMINDER#doc_01");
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
