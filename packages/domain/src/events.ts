import { z } from "zod";
import type { ReceiptDocument } from "./document";
import type { ServiceRecord } from "./reminder";

/**
 * Domain events published on the application's EventBridge bus. The detail is the contract with
 * every consumer, so it is versioned, carries only what consumers need, and never exposes the
 * storage format (no DynamoDB attribute maps, no keys).
 */
export const RECEIPT_EVENTS_SOURCE = "jodmubmib.receipts";

export const ReceiptConfirmedSchema = z.object({
  version: z.literal(1),
  userId: z.string().min(1),
  documentId: z.string().min(1),
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  mileage: z.number().int().nonnegative(),
  confirmedAt: z.string(),
});

export type ReceiptConfirmed = z.infer<typeof ReceiptConfirmedSchema>;

export const RECEIPT_CONFIRMED = "ReceiptConfirmed";

/** Confirmed document → event, or null when it lacks what a reminder needs. */
export function receiptConfirmed(doc: Extract<ReceiptDocument, { status: "confirmed" }>): ReceiptConfirmed | null {
  const { service_date, mileage } = doc.data;
  if (service_date === null || mileage === null) return null;
  return { version: 1, userId: doc.userId, documentId: doc.id, serviceDate: service_date, mileage, confirmedAt: doc.confirmedAt };
}

export function serviceRecordOf(event: ReceiptConfirmed): ServiceRecord {
  return { userId: event.userId, documentId: event.documentId, serviceDate: event.serviceDate, mileage: event.mileage };
}
