// Pure mapping between DynamoDB items and the GraphQL schema. It runs inside the APPSYNC_JS
// runtime (no regex, no try/catch, no classes), so it is written in a deliberately plain subset
// of JavaScript, and it is unit tested in Node.
import type { MaintenanceReminder, ReceiptData, ReceiptDocument, ReceiptItem } from "@jodmubmib/domain";

// Table items (keys + `DocumentItem`) are defined in @jodmubmib/domain/table.
export type { DocumentItem, ReminderItem } from "@jodmubmib/domain/table";

export type GqlItemCategory = "PART" | "LABOR";

export type GqlReceiptItem = {
  category: GqlItemCategory;
  name: string;
  qty: number | null;
  unitPrice: number | null;
};

export type GqlReceiptData = {
  serviceDate: string | null;
  garageName: string | null;
  mileage: number | null;
  totalAmount: number | null;
  items: GqlReceiptItem[];
};

type GqlBase = { id: string; imageKey: string; uploadedAt: string };

export type GqlDocument =
  | (GqlBase & { __typename: "UploadedDocument" })
  | (GqlBase & { __typename: "ExtractingDocument"; attempt: number })
  | (GqlBase & { __typename: "NeedsReviewDocument"; extracted: GqlReceiptData })
  | (GqlBase & { __typename: "ConfirmedDocument"; data: GqlReceiptData; confirmedAt: string })
  | (GqlBase & { __typename: "FailedDocument"; reason: string; retryable: boolean });

/** GraphQL input; optional fields may be absent rather than null. */
export type ConfirmReceiptInput = {
  serviceDate: string;
  garageName?: string | null;
  mileage: number;
  totalAmount?: number | null;
  items: {
    category: GqlItemCategory;
    name: string;
    qty?: number | null;
    unitPrice?: number | null;
  }[];
};

function toGqlItem(item: ReceiptItem): GqlReceiptItem {
  return {
    category: item.category === "part" ? "PART" : "LABOR",
    name: item.name,
    qty: item.qty,
    unitPrice: item.unit_price,
  };
}

export function toGqlReceiptData(data: ReceiptData): GqlReceiptData {
  return {
    serviceDate: data.service_date,
    garageName: data.garage_name,
    mileage: data.mileage,
    totalAmount: data.total_amount,
    items: data.items.map((item) => toGqlItem(item)),
  };
}

/** The `__typename` tells AppSync which implementation of the interface this item is. */
export function toGqlDocument(doc: ReceiptDocument): GqlDocument {
  const base = { id: doc.id, imageKey: doc.imageKey, uploadedAt: doc.uploadedAt };
  switch (doc.status) {
    case "uploaded":
      return { ...base, __typename: "UploadedDocument" };
    case "extracting":
      return { ...base, __typename: "ExtractingDocument", attempt: doc.attempt };
    case "needs_review":
      return { ...base, __typename: "NeedsReviewDocument", extracted: toGqlReceiptData(doc.extracted) };
    case "confirmed":
      return {
        ...base,
        __typename: "ConfirmedDocument",
        data: toGqlReceiptData(doc.data),
        confirmedAt: doc.confirmedAt,
      };
    case "failed":
      return { ...base, __typename: "FailedDocument", reason: doc.reason, retryable: doc.retryable };
  }
}

export function fromConfirmInput(input: ConfirmReceiptInput): ReceiptData {
  return {
    service_date: input.serviceDate,
    garage_name: input.garageName ?? null,
    mileage: input.mileage,
    total_amount: input.totalAmount ?? null,
    items: input.items.map((item) => ({
      category: item.category === "PART" ? "part" : "labor",
      name: item.name,
      qty: item.qty ?? null,
      unit_price: item.unitPrice ?? null,
    })),
  };
}

/**
 * Server-side checks the GraphQL scalars cannot express. The web app validates with the domain
 * package first; this is the last line for any other caller. Returns the first problem found.
 */
export function confirmInputProblem(input: ConfirmReceiptInput): string | null {
  if (input.mileage < 0) return "mileage must be 0 or more";
  if (input.totalAmount !== undefined && input.totalAmount !== null && input.totalAmount < 0) {
    return "totalAmount must be 0 or more";
  }
  if (input.garageName !== undefined && input.garageName !== null && input.garageName.trim() === "") {
    return "garageName cannot be blank";
  }
  const badItem = input.items.find(
    (item) =>
      item.name.trim() === "" ||
      (item.qty !== undefined && item.qty !== null && item.qty <= 0) ||
      (item.unitPrice !== undefined && item.unitPrice !== null && item.unitPrice < 0),
  );
  if (badItem !== undefined) return "each item needs a name, a positive qty and a non-negative unitPrice";
  return null;
}

/** Page size for list queries: default 20, capped at 50. */
export function pageSize(limit: number | null | undefined): number {
  if (limit === undefined || limit === null || limit < 1) return 20;
  return Math.min(limit, 50);
}

export type GqlReminder = { sourceDocumentId: string; dueMileage: number; lastServiceDate: string };

export function toGqlReminder(reminder: MaintenanceReminder): GqlReminder {
  return { sourceDocumentId: reminder.sourceDocumentId, dueMileage: reminder.dueMileage, lastServiceDate: reminder.lastServiceDate };
}
