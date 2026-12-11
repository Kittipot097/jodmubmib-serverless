import { describe, expect, it } from "vitest";
import { parseUploadKey, uploadFromEvent, uploadKey } from "./upload";

function objectCreated(key: string) {
  return {
    version: "0",
    source: "aws.s3",
    "detail-type": "Object Created",
    time: "2026-12-11T08:30:00Z",
    detail: { bucket: { name: "uploads-bucket" }, object: { key, size: 1234 } },
  };
}

describe("upload keys", () => {
  it("round-trips user, document and format", () => {
    expect(uploadKey("user_demo", "01KC0Z", "jpeg")).toBe("uploads/user_demo/01KC0Z.jpg");
    expect(parseUploadKey("uploads/user_demo/01KC0Z.jpg")).toEqual({
      ok: true,
      value: { userId: "user_demo", documentId: "01KC0Z", imageKey: "uploads/user_demo/01KC0Z.jpg", format: "jpeg" },
    });
    // The Guardrail image filter screens JPEG and PNG only, so nothing else becomes a document.
    expect(parseUploadKey("uploads/u/d.webp")).toMatchObject({ ok: false });
    expect(parseUploadKey("uploads/u/d.png")).toMatchObject({ ok: true, value: { format: "png" } });
  });

  it.each([
    "uploads/u/d.gif",
    "uploads/u/d",
    "uploads/u/sub/d.jpg",
    "uploads/../d.jpg",
    "other/u/d.jpg",
    "uploads/u#1/d.jpg",
    `uploads/${"u".repeat(65)}/d.jpg`,
  ])("rejects %s", (key) => {
    expect(parseUploadKey(key)).toEqual({ ok: false, error: { kind: "unexpected_key", key } });
  });
});

describe("uploadFromEvent", () => {
  it("reads the upload from an EventBridge Object Created event", () => {
    expect(uploadFromEvent(objectCreated("uploads/u1/d1.png"))).toEqual({
      ok: true,
      value: { userId: "u1", documentId: "d1", imageKey: "uploads/u1/d1.png", format: "png", uploadedAt: "2026-12-11T08:30:00.000Z" },
    });
  });

  it("rejects other events", () => {
    expect(uploadFromEvent({ ...objectCreated("uploads/u1/d1.png"), "detail-type": "Object Deleted" })).toMatchObject({
      ok: false,
      error: { kind: "unexpected_event" },
    });
    expect(uploadFromEvent(null)).toMatchObject({ ok: false, error: { kind: "unexpected_event" } });
  });

  it("rejects objects outside the upload layout", () => {
    expect(uploadFromEvent(objectCreated("notes.txt"))).toEqual({ ok: false, error: { kind: "unexpected_key", key: "notes.txt" } });
  });
});
