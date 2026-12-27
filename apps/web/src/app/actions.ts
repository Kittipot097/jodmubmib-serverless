"use server";

import { requireUser } from "@/lib/auth/session";
import { documentStore } from "@/lib/document-store";
import type { UploadTarget } from "@/lib/upload";

export type StartUploadResult = { status: "ready"; target: UploadTarget } | { status: "error"; message: string };

/**
 * Ask the API where to upload one receipt photo. The browser then sends the image straight to
 * S3, so image bytes never pass through this server. The browser always sends JPEG (it re-encodes
 * the photo first), so the type is fixed here rather than taken from the client.
 */
export async function startUpload(): Promise<StartUploadResult> {
  // Outside the try: a redirect to the sign-in page is thrown, and must not become an error message.
  const user = await requireUser();
  try {
    const result = await (await documentStore(user)).createUpload("JPEG");
    if (result.ok) return { status: "ready", target: result.value };
    return { status: "error", message: "Uploading needs the AWS backend. Set APPSYNC_URL in apps/web/.env.local." };
  } catch (error) {
    console.error("createUpload failed", error);
    return { status: "error", message: "The upload could not be started. Please try again." };
  }
}
