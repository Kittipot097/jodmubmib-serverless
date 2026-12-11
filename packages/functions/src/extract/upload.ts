import { err, ok, type Result } from "@jodmubmib/domain";
import { z } from "zod";

/** Image formats Bedrock Converse accepts that a phone camera or screenshot produces. */
export type ImageFormat = "jpeg" | "png" | "webp";

/** One uploaded receipt image, identified by its S3 key: `uploads/<userId>/<documentId>.<ext>`. */
export type Upload = {
  userId: string;
  documentId: string;
  imageKey: string;
  format: ImageFormat;
  uploadedAt: string;
};

export const UPLOAD_PREFIX = "uploads/";

const ID = "[A-Za-z0-9_-]{1,64}";
const KEY_PATTERN = new RegExp(`^uploads/(${ID})/(${ID})\\.(jpe?g|png|webp)$`);

export function uploadKey(userId: string, documentId: string, format: ImageFormat): string {
  return `${UPLOAD_PREFIX}${userId}/${documentId}.${format === "jpeg" ? "jpg" : format}`;
}

/**
 * The key is the only link between an S3 object and its document, so it is validated strictly:
 * anything else under the bucket is ignored rather than turned into a document.
 */
export function parseUploadKey(key: string): Result<Omit<Upload, "uploadedAt">, { kind: "unexpected_key"; key: string }> {
  const match = KEY_PATTERN.exec(key);
  if (!match) return err({ kind: "unexpected_key", key });
  const [, userId = "", documentId = "", ext = ""] = match;
  const format: ImageFormat = ext === "png" || ext === "webp" ? ext : "jpeg";
  return ok({ userId, documentId, imageKey: key, format });
}

/** The fields we use from an EventBridge "Object Created" event for an S3 bucket. */
const ObjectCreatedEvent = z.object({
  source: z.literal("aws.s3"),
  "detail-type": z.literal("Object Created"),
  time: z.string(),
  detail: z.object({ object: z.object({ key: z.string() }) }),
});

export type EventProblem = { kind: "unexpected_event"; message: string } | { kind: "unexpected_key"; key: string };

/** EventBridge event → Upload. The event is external input, so it is parsed, not cast. */
export function uploadFromEvent(event: unknown): Result<Upload, EventProblem> {
  const parsed = ObjectCreatedEvent.safeParse(event);
  if (!parsed.success) return err({ kind: "unexpected_event", message: parsed.error.message });
  const key = parseUploadKey(parsed.data.detail.object.key);
  if (!key.ok) return key;
  return ok({ ...key.value, uploadedAt: new Date(parsed.data.time).toISOString() });
}
