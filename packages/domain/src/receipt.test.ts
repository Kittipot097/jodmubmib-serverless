import { describe, expect, it } from "vitest";
import { parseReceipt } from "./receipt";

const valid = {
  service_date: "2026-09-14",
  garage_name: "Somchai Auto",
  mileage: 45200,
  total_amount: 1850,
  items: [{ category: "part", name: "Oil filter", qty: 1, unit_price: 250 }],
};

describe("parseReceipt", () => {
  it("accepts a well-formed extraction", () => {
    const r = parseReceipt(valid);
    expect(r.ok).toBe(true);
  });

  it("accepts nulls for fields the model could not read", () => {
    const r = parseReceipt({ ...valid, garage_name: null, mileage: null, total_amount: null });
    expect(r.ok).toBe(true);
  });

  it("rejects a Buddhist-era style or malformed date and reports the path", () => {
    const r = parseReceipt({ ...valid, service_date: "14/09/2569" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe("invalid_receipt");
      expect(r.error.issues[0]?.path).toBe("service_date");
    }
  });

  it("rejects negative mileage and unknown item categories", () => {
    const r = parseReceipt({
      ...valid,
      mileage: -1,
      items: [{ category: "tax", name: "VAT", qty: 1, unit_price: 10 }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.issues.map((i) => i.path)).toEqual(["mileage", "items.0.category"]);
  });

  it("rejects non-object model output without throwing", () => {
    expect(parseReceipt("I could not read this receipt").ok).toBe(false);
  });
});
