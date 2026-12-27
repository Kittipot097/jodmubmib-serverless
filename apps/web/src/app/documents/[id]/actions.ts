"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/session";
import { documentStore } from "@/lib/document-store";
import { confirmReview, type ReviewError, type ReviewInput } from "@/lib/review";

export type ConfirmState = { status: "idle" } | { status: "error"; error: ReviewError };

const field = (fd: FormData, name: keyof ReviewInput | "documentId"): string => {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
};

export async function confirmAction(_prev: ConfirmState, formData: FormData): Promise<ConfirmState> {
  const documentId = field(formData, "documentId");
  const user = await requireUser(`/documents/${encodeURIComponent(documentId)}`);
  const result = await confirmReview(
    await documentStore(user),
    documentId,
    {
      service_date: field(formData, "service_date"),
      garage_name: field(formData, "garage_name"),
      mileage: field(formData, "mileage"),
      total_amount: field(formData, "total_amount"),
    },
    new Date(),
  );
  if (!result.ok) return { status: "error", error: result.error };

  revalidatePath("/");
  redirect("/");
}
