import { describe, expect, it } from "vitest";
import type { ReceiptData } from "./receipt";
import { scoreExtraction, stringSimilarity } from "./scoring";

function receipt(overrides: Partial<ReceiptData> = {}): ReceiptData {
  return { service_date: null, garage_name: null, mileage: null, total_amount: null, items: [], ...overrides };
}

describe("scoreExtraction", () => {
  it("gives perfect scores for an exact header match", () => {
    const truth = receipt({ service_date: "2025-03-12", garage_name: "อู่ช่างสมชาย", mileage: 45000, total_amount: 1500 });
    const s = scoreExtraction({ ...truth }, truth);
    expect(s).toMatchObject({ precision: 1, recall: 1, f1: 1, truePositives: 4, falsePositives: 0, falseNegatives: 0 });
  });

  it("skips fields that are null on both sides", () => {
    const s = scoreExtraction(receipt(), receipt());
    expect(s.fields).toHaveLength(0);
    expect(s).toMatchObject({ precision: 1, recall: 1, f1: 1 });
  });

  it("counts a wrong value as both a false positive and a false negative", () => {
    const s = scoreExtraction(receipt({ mileage: 45001 }), receipt({ mileage: 45000 }));
    expect(s).toMatchObject({ truePositives: 0, falsePositives: 1, falseNegatives: 1, f1: 0 });
  });

  it("counts a hallucinated value as a false positive only", () => {
    const s = scoreExtraction(receipt({ garage_name: "Made up" }), receipt());
    expect(s).toMatchObject({ falsePositives: 1, falseNegatives: 0, precision: 0, recall: 1 });
  });

  it("matches items by name similarity and compares qty / unit_price", () => {
    const truth = receipt({
      items: [
        { category: "part", name: "น้ำมันเครื่อง", qty: 1, unit_price: 1200 },
        { category: "labor", name: "ค่าแรง", qty: 1, unit_price: 300 },
      ],
    });
    const extracted = receipt({
      items: [
        { category: "part", name: "น้ำมันเครื่อง 4L", qty: 1, unit_price: 1200 },
        { category: "labor", name: "ค่าแรง", qty: null, unit_price: 350 },
        { category: "part", name: "ไส้กรอง", qty: 1, unit_price: 100 },
      ],
    });
    const s = scoreExtraction(extracted, truth);
    const byField = Object.fromEntries(s.fields.map((f) => [f.field, f]));
    expect(byField["item[น้ำมันเครื่อง].unit_price"]?.truePositive).toBe(true);
    expect(byField["item[ค่าแรง].qty"]?.falseNegative).toBe(true);
    expect(byField["item[ค่าแรง].unit_price"]).toMatchObject({ falsePositive: true, falseNegative: true });
    expect(byField["item[ไส้กรอง].name"]?.falsePositive).toBe(true);
  });

  it("does not pair front and rear tyres (similarity exactly at threshold)", () => {
    const truth = receipt({ items: [{ category: "part", name: "ยางหน้า", qty: 2, unit_price: 2000 }] });
    const extracted = receipt({ items: [{ category: "part", name: "ยางหลัง", qty: 2, unit_price: 2000 }] });
    const s = scoreExtraction(extracted, truth);
    expect(s).toMatchObject({ truePositives: 0, falsePositives: 1, falseNegatives: 1 });
  });

  it("never pairs items across categories", () => {
    const truth = receipt({ items: [{ category: "labor", name: "เปลี่ยนน้ำมัน", qty: 1, unit_price: 200 }] });
    const extracted = receipt({ items: [{ category: "part", name: "เปลี่ยนน้ำมัน", qty: 1, unit_price: 200 }] });
    expect(scoreExtraction(extracted, truth).truePositives).toBe(0);
  });
});

describe("stringSimilarity", () => {
  it("is 1 for strings equal after normalisation", () => {
    expect(stringSimilarity("  Oil  Filter ", "oil filter")).toBe(1);
  });
  it("is 0 for disjoint strings", () => {
    expect(stringSimilarity("abc", "xyz")).toBe(0);
  });
  it("handles single-character strings", () => {
    expect(stringSimilarity("a", "b")).toBe(0);
  });
});
