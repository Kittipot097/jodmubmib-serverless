import { sampleDocuments, type ReceiptDocument } from "@jodmubmib/domain";
import { describe, expect, it } from "vitest";
import { documentSk, reminderSk, userPk } from "../src/resolvers/keys";
import {
  confirmInputProblem,
  fromConfirmInput,
  pageSize,
  toDocumentItem,
  toGqlDocument,
  toGqlReceiptData,
  type ConfirmReceiptInput,
} from "../src/resolvers/mapping";

const base = { id: "doc_x", userId: "user_demo", imageKey: "uploads/user_demo/doc_x.jpg", uploadedAt: "2026-12-01T00:00:00.000Z" };

const validInput: ConfirmReceiptInput = {
  serviceDate: "2026-11-28",
  garageName: "Somchai Auto Service",
  mileage: 52_310,
  totalAmount: 3_400,
  items: [{ category: "PART", name: "Front brake pads", qty: 1, unitPrice: 2_600 }],
};

describe("keys", () => {
  it("builds keys from docs/data-model.md", () => {
    expect(userPk("u1")).toBe("USER#u1");
    expect(documentSk("doc_01")).toBe("DOC#doc_01");
    expect(reminderSk("doc_01")).toBe("REMINDER#doc_01");
  });
});

describe("toDocumentItem", () => {
  it("adds the keys and entity type to the domain object", () => {
    const doc: ReceiptDocument = { ...base, status: "uploaded" };
    expect(toDocumentItem(doc)).toEqual({ ...doc, PK: "USER#user_demo", SK: "DOC#doc_x", entity: "Document" });
  });
});

describe("toGqlDocument", () => {
  it.each<[ReceiptDocument, string]>([
    [{ ...base, status: "uploaded" }, "UploadedDocument"],
    [{ ...base, status: "extracting", attempt: 2 }, "ExtractingDocument"],
    [{ ...base, status: "failed", reason: "unreadable", retryable: false }, "FailedDocument"],
    ...sampleDocuments.map((d): [ReceiptDocument, string] => [
      d,
      { confirmed: "ConfirmedDocument", needs_review: "NeedsReviewDocument", extracting: "ExtractingDocument" }[
        d.status as "confirmed" | "needs_review" | "extracting"
      ],
    ]),
  ])("maps a %s item to its GraphQL type", (doc, typename) => {
    expect(toGqlDocument(doc).__typename).toBe(typename);
  });

  it("never exposes the user id or keys", () => {
    const gql = toGqlDocument({ ...base, status: "uploaded" });
    expect(gql).toEqual({ __typename: "UploadedDocument", id: base.id, imageKey: base.imageKey, uploadedAt: base.uploadedAt });
  });

  it("renames receipt fields to camelCase and upper-cases categories", () => {
    const confirmed = sampleDocuments.find((d) => d.status === "confirmed");
    if (confirmed?.status !== "confirmed") throw new Error("fixture missing");
    expect(toGqlDocument(confirmed)).toMatchObject({
      __typename: "ConfirmedDocument",
      confirmedAt: confirmed.confirmedAt,
      data: {
        serviceDate: "2026-09-14",
        mileage: 45_200,
        items: expect.arrayContaining([{ category: "LABOR", name: "Oil change labour", qty: 1, unitPrice: 400 }]),
      },
    });
  });
});

describe("fromConfirmInput", () => {
  it("is the inverse of toGqlReceiptData", () => {
    expect(toGqlReceiptData(fromConfirmInput(validInput))).toEqual(validInput);
  });

  it("turns absent optional fields into null, which the domain schema expects", () => {
    const data = fromConfirmInput({ serviceDate: "2026-11-28", mileage: 1, items: [{ category: "LABOR", name: "Labour" }] });
    expect(data).toEqual({
      service_date: "2026-11-28",
      garage_name: null,
      mileage: 1,
      total_amount: null,
      items: [{ category: "labor", name: "Labour", qty: null, unit_price: null }],
    });
  });
});

describe("confirmInputProblem", () => {
  it("accepts a valid input", () => {
    expect(confirmInputProblem(validInput)).toBeNull();
  });

  it.each<[string, Partial<ConfirmReceiptInput>]>([
    ["negative mileage", { mileage: -1 }],
    ["negative total", { totalAmount: -5 }],
    ["blank garage name", { garageName: "   " }],
    ["item without a name", { items: [{ category: "PART", name: " " }] }],
    ["item with zero qty", { items: [{ category: "PART", name: "Oil", qty: 0 }] }],
    ["item with negative price", { items: [{ category: "PART", name: "Oil", unitPrice: -1 }] }],
  ])("rejects %s", (_label, patch) => {
    expect(confirmInputProblem({ ...validInput, ...patch })).toEqual(expect.any(String));
  });
});

describe("pageSize", () => {
  it.each([
    [undefined, 20],
    [null, 20],
    [0, 20],
    [10, 10],
    [500, 50],
  ])("limit %s → %s", (limit, expected) => {
    expect(pageSize(limit)).toBe(expected);
  });
});
