import { S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { parseUploadKey, MAX_IMAGE_BYTES } from "../extract/upload";
import { BadRequestError, createS3Presign, createUploadTarget, UPLOAD_TTL_SECONDS, type Presign } from "./target";

const now = new Date("2026-12-11T10:00:00.000Z");
const deps = (presign: Presign = async () => ({ url: "https://bucket.s3.amazonaws.com/", fields: { key: "k", Policy: "p" } })) => ({
  presign,
  now: () => now,
  randomBytes: (n: number) => new Uint8Array(n).fill(7),
});

const event = (sub: string | undefined, args: Record<string, unknown>) => ({ arguments: args, identity: { sub }, info: { fieldName: "createUpload" } });

describe("createUploadTarget", () => {
  it("picks a time-ordered id and signs a key the extract Lambda accepts", async () => {
    const presign = vi.fn<Presign>().mockResolvedValue({ url: "https://bucket.s3.amazonaws.com/", fields: { key: "k", Policy: "p" } });

    const target = await createUploadTarget(event("user_demo", { imageType: "JPEG" }), deps(presign));

    expect(target.documentId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(target.fields).toEqual([
      { name: "key", value: "k" },
      { name: "Policy", value: "p" },
    ]);
    expect(target.expiresAt).toBe("2026-12-11T10:05:00.000Z");
    const request = presign.mock.calls[0]?.[0];
    expect(request).toEqual({
      key: `uploads/user_demo/${target.documentId}.jpg`,
      contentType: "image/jpeg",
      maxBytes: MAX_IMAGE_BYTES,
      expiresSeconds: UPLOAD_TTL_SECONDS,
    });
    expect(parseUploadKey(request?.key ?? "")).toMatchObject({ ok: true, value: { userId: "user_demo", format: "jpeg" } });
  });

  it("signs PNG uploads with the PNG content type", async () => {
    const presign = vi.fn<Presign>().mockResolvedValue({ url: "u", fields: {} });
    await createUploadTarget(event("u1", { imageType: "PNG" }), deps(presign));
    expect(presign.mock.calls[0]?.[0]).toMatchObject({ contentType: "image/png", key: expect.stringMatching(/\.png$/) });
  });

  it.each([
    ["a user id that would escape the prefix", "../other", { imageType: "JPEG" }],
    ["an image type the pipeline cannot screen", "u1", { imageType: "WEBP" }],
    ["missing arguments", "u1", {}],
    ["a caller without an identity", undefined, { imageType: "JPEG" }],
    ["a user id passed as an argument instead", undefined, { userId: "u1", imageType: "JPEG" }],
  ])("rejects %s", async (_case, sub, args) => {
    await expect(createUploadTarget(event(sub, args), deps())).rejects.toThrow(BadRequestError);
  });
});

describe("createS3Presign", () => {
  it("pins the key, content type and size range in the signed policy", async () => {
    const client = new S3Client({
      region: "ap-southeast-1",
      credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
    });
    const { url, fields } = await createS3Presign(client, "my-bucket")({
      key: "uploads/u1/d1.jpg",
      contentType: "image/jpeg",
      maxBytes: 100,
      expiresSeconds: 60,
    });

    expect(url).toContain("my-bucket");
    expect(fields).toMatchObject({ key: "uploads/u1/d1.jpg", "Content-Type": "image/jpeg" });
    const policy = JSON.parse(Buffer.from(fields.Policy ?? "", "base64").toString("utf8")) as { conditions: unknown[] };
    expect(policy.conditions).toEqual(
      expect.arrayContaining([
        { bucket: "my-bucket" },
        { key: "uploads/u1/d1.jpg" },
        ["content-length-range", 1, 100],
        ["eq", "$Content-Type", "image/jpeg"],
      ]),
    );
  });
});
