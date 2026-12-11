import "server-only";
import {
  err,
  ok,
  ReceiptDataSchema,
  reminderIdFor,
  type MaintenanceReminder,
  type ReceiptData,
  type ReceiptDocument,
} from "@jodmubmib/domain";
import { z } from "zod";
import type { ConfirmedDocument, DocumentStore } from "./document-store";

export type GraphqlResponse = {
  data?: unknown;
  errors?: { message: string; errorType?: string | null }[];
};

/** Sends one GraphQL operation. Injected so the adapter can be tested without AWS. */
export type GraphqlTransport = (query: string, variables: Record<string, unknown>) => Promise<GraphqlResponse>;

const RECEIPT_DATA = /* GraphQL */ `
  fragment ReceiptDataFields on ReceiptData {
    serviceDate garageName mileage totalAmount
    items { category name qty unitPrice }
  }`;

const DOCUMENT = /* GraphQL */ `
  fragment DocumentFields on ReceiptDocument {
    __typename id imageKey uploadedAt
    ... on ExtractingDocument { attempt }
    ... on NeedsReviewDocument { extracted { ...ReceiptDataFields } }
    ... on ConfirmedDocument { confirmedAt data { ...ReceiptDataFields } }
    ... on FailedDocument { reason retryable }
  }
  ${RECEIPT_DATA}`;

export const LIST_DOCUMENTS = /* GraphQL */ `
  query ListDocuments($userId: ID!, $nextToken: String) {
    documents(userId: $userId, limit: 50, nextToken: $nextToken) { items { ...DocumentFields } nextToken }
  }
  ${DOCUMENT}`;

export const GET_DOCUMENT = /* GraphQL */ `
  query GetDocument($userId: ID!, $id: ID!) {
    document(userId: $userId, id: $id) { ...DocumentFields }
  }
  ${DOCUMENT}`;

export const CONFIRM_DOCUMENT = /* GraphQL */ `
  mutation ConfirmDocument($userId: ID!, $id: ID!, $data: ConfirmReceiptInput!) {
    confirmDocument(userId: $userId, id: $id, data: $data) { ...DocumentFields }
  }
  ${DOCUMENT}`;

export const CREATE_UPLOAD = /* GraphQL */ `
  mutation CreateUpload($userId: ID!, $imageType: ImageType!) {
    createUpload(userId: $userId, imageType: $imageType) { documentId url fields { name value } expiresAt }
  }`;

export const NEXT_REMINDER = /* GraphQL */ `
  query NextReminder($userId: ID!) {
    nextReminder(userId: $userId) { sourceDocumentId dueMileage lastServiceDate }
  }`;

// The API response is input from outside this process, so it is parsed, not cast. The GraphQL
// shape is converted to the domain shape and then validated by the domain's own schema.
const GqlReceiptData = z
  .object({
    serviceDate: z.string().nullable(),
    garageName: z.string().nullable(),
    mileage: z.number().nullable(),
    totalAmount: z.number().nullable(),
    items: z.array(
      z.object({
        category: z.enum(["PART", "LABOR"]),
        name: z.string(),
        qty: z.number().nullable(),
        unitPrice: z.number().nullable(),
      }),
    ),
  })
  .transform(
    (d): ReceiptData => ({
      service_date: d.serviceDate,
      garage_name: d.garageName,
      mileage: d.mileage,
      total_amount: d.totalAmount,
      items: d.items.map((i) => ({
        category: i.category === "PART" ? "part" : "labor",
        name: i.name,
        qty: i.qty,
        unit_price: i.unitPrice,
      })),
    }),
  )
  .pipe(ReceiptDataSchema);

const base = { id: z.string(), imageKey: z.string(), uploadedAt: z.string() };
const GqlDocument = z.discriminatedUnion("__typename", [
  z.object({ __typename: z.literal("UploadedDocument"), ...base }),
  z.object({ __typename: z.literal("ExtractingDocument"), ...base, attempt: z.number().int() }),
  z.object({ __typename: z.literal("NeedsReviewDocument"), ...base, extracted: GqlReceiptData }),
  z.object({ __typename: z.literal("ConfirmedDocument"), ...base, data: GqlReceiptData, confirmedAt: z.string() }),
  z.object({ __typename: z.literal("FailedDocument"), ...base, reason: z.string(), retryable: z.boolean() }),
]);

function toDomain(raw: unknown, userId: string): ReceiptDocument {
  const parsed = GqlDocument.safeParse(raw);
  if (!parsed.success) throw new Error(`AppSync returned a document that does not match the contract: ${parsed.error.message}`);
  const { id, imageKey, uploadedAt } = parsed.data;
  const common = { userId, id, imageKey, uploadedAt };
  switch (parsed.data.__typename) {
    case "UploadedDocument":
      return { ...common, status: "uploaded" };
    case "ExtractingDocument":
      return { ...common, status: "extracting", attempt: parsed.data.attempt };
    case "NeedsReviewDocument":
      return { ...common, status: "needs_review", extracted: parsed.data.extracted };
    case "ConfirmedDocument":
      return { ...common, status: "confirmed", data: parsed.data.data, confirmedAt: parsed.data.confirmedAt };
    case "FailedDocument":
      return { ...common, status: "failed", reason: parsed.data.reason, retryable: parsed.data.retryable };
  }
}

function toConfirmInput(data: ReceiptData) {
  return {
    serviceDate: data.service_date,
    garageName: data.garage_name,
    mileage: data.mileage,
    totalAmount: data.total_amount,
    items: data.items.map((i) => ({
      category: i.category === "part" ? "PART" : "LABOR",
      name: i.name,
      qty: i.qty,
      unitPrice: i.unit_price,
    })),
  };
}

function dataOrThrow(res: GraphqlResponse, operation: string): Record<string, unknown> {
  if (res.errors?.length) {
    throw new Error(`${operation} failed: ${res.errors.map((e) => `${e.errorType ?? "Error"}: ${e.message}`).join("; ")}`);
  }
  if (typeof res.data !== "object" || res.data === null) throw new Error(`${operation} returned no data`);
  return res.data as Record<string, unknown>;
}

const GqlReminder = z.object({
  sourceDocumentId: z.string(),
  dueMileage: z.number().int().nonnegative(),
  lastServiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const GqlUploadTarget = z.object({
  documentId: z.string(),
  url: z.url({ protocol: /^https$/ }),
  fields: z.array(z.object({ name: z.string(), value: z.string() })),
  expiresAt: z.string(),
});

const Page = z.object({ items: z.array(z.unknown()), nextToken: z.string().nullable() });

/** Upper bound on pages fetched for one list, so a bug cannot loop forever. */
const MAX_PAGES = 20;

export function createAppSyncStore(send: GraphqlTransport): DocumentStore {
  return {
    async list(userId) {
      const docs: ReceiptDocument[] = [];
      let nextToken: string | null = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const data = dataOrThrow(await send(LIST_DOCUMENTS, { userId, nextToken }), "ListDocuments");
        const { items, nextToken: next } = Page.parse(data.documents);
        docs.push(...items.map((raw) => toDomain(raw, userId)));
        nextToken = next;
        if (nextToken === null) break;
      }
      return docs;
    },

    async get(userId, id) {
      const data = dataOrThrow(await send(GET_DOCUMENT, { userId, id }), "GetDocument");
      return data.document === null ? null : toDomain(data.document, userId);
    },

    async saveConfirmation(doc) {
      const res = await send(CONFIRM_DOCUMENT, { userId: doc.userId, id: doc.id, data: toConfirmInput(doc.data) });
      // The resolver's condition failed: someone else changed the document first.
      if (res.errors?.some((e) => e.errorType === "InvalidTransition")) return err({ kind: "conflict" });
      const saved = toDomain(dataOrThrow(res, "ConfirmDocument").confirmDocument, doc.userId);
      if (saved.status !== "confirmed") throw new Error(`ConfirmDocument returned a ${saved.status} document`);
      return ok(saved satisfies ConfirmedDocument);
    },

    async nextReminder(userId): Promise<MaintenanceReminder | null> {
      const data = dataOrThrow(await send(NEXT_REMINDER, { userId }), "NextReminder");
      if (data.nextReminder === null) return null;
      const r = GqlReminder.parse(data.nextReminder);
      return { id: reminderIdFor(r.sourceDocumentId), userId, ...r };
    },

    async createUpload(userId, imageType) {
      const data = dataOrThrow(await send(CREATE_UPLOAD, { userId, imageType }), "CreateUpload");
      return ok(GqlUploadTarget.parse(data.createUpload));
    },
  };
}
