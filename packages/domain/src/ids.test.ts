import { describe, expect, it } from "vitest";
import { documentId } from "./ids";

const zeros = new Uint8Array(10);

describe("documentId", () => {
  it("encodes time and randomness as a 26-character ULID", () => {
    // Reference value from the ULID spec's example timestamp.
    expect(documentId(1_469_918_176_385, zeros)).toBe("01ARYZ6S410000000000000000");
    expect(documentId(0, new Uint8Array(10).fill(255))).toBe("0000000000ZZZZZZZZZZZZZZZZ");
  });

  it("sorts by creation time as a plain string", () => {
    const earlier = documentId(Date.UTC(2026, 11, 11, 8, 0, 0), new Uint8Array(10).fill(255));
    const later = documentId(Date.UTC(2026, 11, 11, 8, 0, 1), zeros);
    expect([later, earlier].sort()).toEqual([earlier, later]);
  });

  it("rejects inputs outside the spec", () => {
    expect(() => documentId(-1, zeros)).toThrow(RangeError);
    expect(() => documentId(2 ** 48, zeros)).toThrow(RangeError);
    expect(() => documentId(0, new Uint8Array(9))).toThrow(RangeError);
  });
});
