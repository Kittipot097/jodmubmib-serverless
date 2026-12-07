import "server-only";
import {
  confirmDocument,
  err,
  parseReceipt,
  type ReceiptData,
  type Result,
  type TransitionError,
} from "@jodmubmib/domain";
import type { ConfirmedDocument, DocumentStore, SaveConflict } from "./document-store";

export type ReviewInput = {
  service_date: string;
  garage_name: string;
  mileage: string;
  total_amount: string;
};

export type ReviewError =
  | { kind: "not_found" }
  | SaveConflict
  | { kind: "invalid_input"; fieldErrors: Partial<Record<keyof ReviewInput, string>> }
  | TransitionError;

const blankToNull = (s: string): string | null => (s.trim() === "" ? null : s.trim());

function toNumberOrNull(s: string): number | null | "NaN" {
  const v = blankToNull(s);
  if (v === null) return null;
  const n = Number(v.replace(/,/g, ""));
  return Number.isFinite(n) ? n : "NaN";
}

/** Turn raw form strings into ReceiptData, keeping the line items the model extracted. */
export function parseReviewInput(
  input: ReviewInput,
  items: ReceiptData["items"],
): Result<ReceiptData, Extract<ReviewError, { kind: "invalid_input" }>> {
  const mileage = toNumberOrNull(input.mileage);
  const total = toNumberOrNull(input.total_amount);
  const fieldErrors: Partial<Record<keyof ReviewInput, string>> = {};
  if (mileage === "NaN") fieldErrors.mileage = "Enter the odometer reading as a number, e.g. 45200.";
  if (total === "NaN") fieldErrors.total_amount = "Enter the total as a number, e.g. 1850.";
  if (mileage === "NaN" || total === "NaN") return err({ kind: "invalid_input", fieldErrors });

  const parsed = parseReceipt({
    service_date: blankToNull(input.service_date),
    garage_name: blankToNull(input.garage_name),
    mileage,
    total_amount: total,
    items,
  });
  if (parsed.ok) return parsed;

  for (const issue of parsed.error.issues) {
    const field = issue.path as keyof ReviewInput;
    if (field in input) fieldErrors[field] = messageFor(field);
  }
  return err({ kind: "invalid_input", fieldErrors });
}

function messageFor(field: keyof ReviewInput): string {
  switch (field) {
    case "service_date":
      return "Use the format YYYY-MM-DD.";
    case "mileage":
      return "Mileage must be a whole number of kilometres, 0 or more.";
    case "total_amount":
      return "Total must be 0 or more.";
    case "garage_name":
      return "Garage name cannot be blank spaces.";
  }
}

export async function confirmReview(
  store: DocumentStore,
  userId: string,
  documentId: string,
  input: ReviewInput,
  now: Date,
): Promise<Result<ConfirmedDocument, ReviewError>> {
  const doc = await store.get(userId, documentId);
  if (!doc) return err({ kind: "not_found" });
  if (doc.status !== "needs_review") {
    return err({ kind: "invalid_transition", from: doc.status, to: "confirmed" });
  }

  const reviewed = parseReviewInput(input, doc.extracted.items);
  if (!reviewed.ok) return reviewed;

  const confirmed = confirmDocument(doc, reviewed.value, now.toISOString());
  if (!confirmed.ok) return confirmed;

  // The store re-checks the status atomically; between our read and this write another request
  // may have confirmed the same receipt.
  return store.saveConfirmation(confirmed.value);
}
