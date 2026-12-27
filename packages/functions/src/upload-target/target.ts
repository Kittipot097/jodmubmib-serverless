import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import type { S3Client } from "@aws-sdk/client-s3";
import { documentId } from "@jodmubmib/domain";
import { z } from "zod";
import { CONTENT_TYPES, KeyIdSchema, MAX_IMAGE_BYTES, uploadKey, type ImageFormat } from "../extract/upload";

/** How long the browser has to start the upload. */
export const UPLOAD_TTL_SECONDS = 300;

/** Where and how the browser uploads one receipt image: an S3 presigned POST. */
export type UploadTarget = {
  documentId: string;
  url: string;
  /** Form fields to send before the file, in order. */
  fields: { name: string; value: string }[];
  expiresAt: string;
};

export type PresignRequest = { key: string; contentType: string; maxBytes: number; expiresSeconds: number };
export type Presign = (request: PresignRequest) => Promise<{ url: string; fields: Record<string, string> }>;

export type TargetDeps = { presign: Presign; now: () => Date; randomBytes: (n: number) => Uint8Array };

/**
 * What AppSync passes to a direct Lambda resolver for Mutation.createUpload. `identity` is the
 * token AppSync has verified; the user id comes from there, not from the arguments (ADR 0008).
 */
const CreateUploadEvent = z.object({
  identity: z.object({ sub: KeyIdSchema }),
  arguments: z.object({ imageType: z.enum(["JPEG", "PNG"]) }),
});

const FORMATS: Record<"JPEG" | "PNG", ImageFormat> = { JPEG: "jpeg", PNG: "png" };

/** Thrown for arguments the GraphQL schema cannot rule out; AppSync returns it as a field error. */
export class BadRequestError extends Error {
  override name = "BadRequest";
}

/**
 * Mutation.createUpload. The server picks the document id (a ULID) and therefore the S3 key, so
 * a caller can neither overwrite another document nor upload outside its own prefix. The signed
 * policy pins the key, the content type and the size range; S3 rejects any upload that differs.
 */
export async function createUploadTarget(event: unknown, deps: TargetDeps): Promise<UploadTarget> {
  const parsed = CreateUploadEvent.safeParse(event);
  if (!parsed.success) throw new BadRequestError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const userId = parsed.data.identity.sub;
  const { imageType } = parsed.data.arguments;
  const format = FORMATS[imageType];

  const now = deps.now();
  const id = documentId(now.getTime(), deps.randomBytes(10));
  const key = uploadKey(userId, id, format);
  const { url, fields } = await deps.presign({
    key,
    contentType: CONTENT_TYPES[format],
    maxBytes: MAX_IMAGE_BYTES,
    expiresSeconds: UPLOAD_TTL_SECONDS,
  });
  return {
    documentId: id,
    url,
    fields: Object.entries(fields).map(([name, value]) => ({ name, value })),
    expiresAt: new Date(now.getTime() + UPLOAD_TTL_SECONDS * 1000).toISOString(),
  };
}

export function createS3Presign(client: S3Client, bucket: string): Presign {
  return async ({ key, contentType, maxBytes, expiresSeconds }) =>
    createPresignedPost(client, {
      Bucket: bucket,
      Key: key,
      Fields: { "Content-Type": contentType },
      Conditions: [
        ["content-length-range", 1, maxBytes],
        ["eq", "$Content-Type", contentType],
      ],
      Expires: expiresSeconds,
    });
}
