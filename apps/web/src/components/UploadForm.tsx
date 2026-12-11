"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { startUpload } from "@/app/actions";
import { fitWithin, MAX_UPLOAD_BYTES, uploadFormData } from "@/lib/upload";

type Phase = { kind: "idle" } | { kind: "working"; message: string } | { kind: "error"; message: string };

/**
 * Decode the photo, apply its EXIF rotation, shrink it to the size the model reads, and re-encode
 * it as JPEG. Re-encoding also drops the photo's metadata, including any GPS location.
 */
async function toJpeg(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const { width, height } = fitWithin(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas");
  context.fillStyle = "#fff"; // transparent PNG areas would otherwise turn black
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("JPEG encoding failed"))), "image/jpeg", 0.85),
  );
}

// Client Component: the photo goes from the browser straight to S3 with a presigned POST.
export function UploadForm() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("receipt");
    if (!(file instanceof File) || file.size === 0) {
      setPhase({ kind: "error", message: "Choose a photo of a receipt first." });
      return;
    }

    setPhase({ kind: "working", message: "Preparing the photo…" });
    let image: Blob;
    try {
      image = await toJpeg(file);
    } catch {
      setPhase({ kind: "error", message: "This file could not be opened as an image. Use a JPEG or PNG photo." });
      return;
    }
    if (image.size > MAX_UPLOAD_BYTES) {
      setPhase({ kind: "error", message: "This photo is too large even after resizing. Try a smaller one." });
      return;
    }

    setPhase({ kind: "working", message: "Uploading…" });
    const started = await startUpload();
    if (started.status === "error") {
      setPhase({ kind: "error", message: started.message });
      return;
    }
    const response = await fetch(started.target.url, { method: "POST", body: uploadFormData(started.target, image) }).catch(
      () => null,
    );
    if (!response?.ok) {
      setPhase({ kind: "error", message: `The upload did not go through${response ? ` (${response.status})` : ""}. Please try again.` });
      return;
    }

    form.reset();
    setPhase({ kind: "idle" });
    // The list shows the new receipt and refreshes itself until it has been read.
    router.push(`/?uploaded=${started.target.documentId}`);
  }

  const working = phase.kind === "working";
  return (
    <form onSubmit={onSubmit} noValidate className="space-y-3">
      <div>
        <label htmlFor="receipt" className="block font-medium">
          Receipt photo
        </label>
        <p id="receipt-hint" className="text-sm text-[var(--muted)]">
          A clear, flat photo of one receipt. It is resized and its location data removed before upload.
        </p>
        <input
          id="receipt"
          name="receipt"
          type="file"
          accept="image/*"
          aria-describedby="receipt-hint"
          disabled={working}
          className="mt-2 block w-full text-sm"
        />
      </div>
      <button
        type="submit"
        disabled={working}
        className="rounded bg-[var(--fg)] px-4 py-2 font-medium text-[var(--bg)] disabled:opacity-60"
      >
        Upload receipt
      </button>
      <p role="status" className="text-sm">
        {working ? phase.message : ""}
      </p>
      <div role="alert">{phase.kind === "error" && <p className="rounded border border-[var(--accent)] p-3 text-sm">{phase.message}</p>}</div>
    </form>
  );
}
