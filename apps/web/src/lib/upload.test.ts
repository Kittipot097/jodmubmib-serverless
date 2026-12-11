import type { ReceiptDocument } from "@jodmubmib/domain";
import { describe, expect, it } from "vitest";
import { fitWithin, isProcessing, parseDocumentId, uploadFormData } from "./upload";

describe("fitWithin", () => {
  it("scales the longest edge down to the limit, keeping the aspect ratio", () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 1568, height: 1176 });
    expect(fitWithin(3024, 4032)).toEqual({ width: 1176, height: 1568 });
  });

  it("never scales up", () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it("keeps at least one pixel on extreme aspect ratios", () => {
    expect(fitWithin(100_000, 10, 1000)).toEqual({ width: 1000, height: 1 });
  });
});

describe("uploadFormData", () => {
  it("puts the signed fields first, in order, and the file last", () => {
    const form = uploadFormData(
      {
        documentId: "d",
        url: "https://bucket.s3.amazonaws.com/",
        fields: [
          { name: "key", value: "uploads/u/d.jpg" },
          { name: "Content-Type", value: "image/jpeg" },
          { name: "Policy", value: "p" },
        ],
        expiresAt: "x",
      },
      new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }),
    );
    expect([...form.keys()]).toEqual(["key", "Content-Type", "Policy", "file"]);
    expect((form.get("file") as File).name).toBe("receipt.jpg");
  });
});

describe("parseDocumentId", () => {
  it("accepts ULIDs only", () => {
    expect(parseDocumentId("01KC5Z3V2WJ8Q6Y1T0N4R9M7HX")).toBe("01KC5Z3V2WJ8Q6Y1T0N4R9M7HX");
    expect(parseDocumentId("doc_01")).toBeNull();
    expect(parseDocumentId(["01KC5Z3V2WJ8Q6Y1T0N4R9M7HX"])).toBeNull();
    expect(parseDocumentId(undefined)).toBeNull();
  });
});

describe("isProcessing", () => {
  const doc = (id: string, status: "uploaded" | "extracting" | "failed") =>
    ({ id, userId: "u", imageKey: "k", uploadedAt: "t", status, ...(status === "extracting" && { attempt: 1 }), ...(status === "failed" && { reason: "r", retryable: false }) }) as ReceiptDocument;

  it("is true while the uploaded receipt has not appeared yet", () => {
    expect(isProcessing([doc("a", "failed")], "b")).toBe(true);
  });

  it("is true while any receipt is being read", () => {
    expect(isProcessing([doc("a", "uploaded")], null)).toBe(true);
    expect(isProcessing([doc("a", "extracting")], "a")).toBe(true);
  });

  it("is false once everything has settled", () => {
    expect(isProcessing([doc("a", "failed")], "a")).toBe(false);
    expect(isProcessing([], null)).toBe(false);
  });
});
