import { describe, expect, it } from "vitest";
import { assertNever, err, mapResult, ok, type Result } from "./result";

type E = { kind: "boom" };

describe("Result", () => {
  it("maps the success value", () => {
    const r: Result<number, E> = ok(2);
    expect(mapResult(r, (n) => n * 10)).toEqual({ ok: true, value: 20 });
  });

  it("passes failures through untouched", () => {
    const r: Result<number, E> = err({ kind: "boom" });
    expect(mapResult<number, number, E>(r, (n) => n * 10)).toEqual({ ok: false, error: { kind: "boom" } });
  });

  it("assertNever throws if reached at runtime", () => {
    expect(() => assertNever("x" as never)).toThrow(/Unhandled variant/);
  });
});
