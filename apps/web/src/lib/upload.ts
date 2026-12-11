// Upload helpers shared by the server action and the browser. No I/O here, so they are unit-tested.
import type { ReceiptDocument } from "@jodmubmib/domain";

export type ImageType = "JPEG" | "PNG";

/** An S3 presigned POST for one receipt image, as returned by Mutation.createUpload. */
export type UploadTarget = {
  documentId: string;
  url: string;
  fields: { name: string; value: string }[];
  expiresAt: string;
};

/** Bedrock's image limit; the signed upload policy rejects anything larger. */
export const MAX_UPLOAD_BYTES = 3_750_000;

/**
 * Longest edge sent to the model. Claude scales larger images down to about this size anyway, so
 * resizing in the browser costs nothing in accuracy and keeps phone photos far below the limit.
 */
export const MAX_EDGE = 1568;

/** Scale (width, height) down to fit within `maxEdge`, keeping the aspect ratio. Never scales up. */
export function fitWithin(width: number, height: number, maxEdge = MAX_EDGE): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The multipart body S3 expects: the signed fields first, in order, then the file. */
export function uploadFormData(target: UploadTarget, image: Blob, filename = "receipt.jpg"): FormData {
  const form = new FormData();
  for (const { name, value } of target.fields) form.append(name, value);
  form.append("file", image, filename);
  return form;
}

/** Document ids are ULIDs; anything else in the query string is ignored. */
export function parseDocumentId(value: unknown): string | null {
  return typeof value === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(value) ? value : null;
}

/**
 * Whether the list is still changing on its own: a receipt is being read, or the one just
 * uploaded has not appeared yet (the document is created when the image reaches S3).
 */
export function isProcessing(docs: ReceiptDocument[], justUploaded: string | null): boolean {
  if (justUploaded !== null && !docs.some((d) => d.id === justUploaded)) return true;
  return docs.some((d) => d.status === "uploaded" || d.status === "extracting");
}
