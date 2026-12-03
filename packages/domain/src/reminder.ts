import type { ReceiptDocument } from "./document";

/** Same rule as the JodMubMib app: next service is due every 10,000 km. */
export const REMINDER_INTERVAL_KM = 10_000;

export type MaintenanceReminder = {
  /** Deterministic id = idempotency key: re-processing the same event yields the same reminder. */
  id: string;
  userId: string;
  sourceDocumentId: string;
  dueMileage: number;
  lastServiceDate: string;
};

export function reminderIdFor(documentId: string): string {
  return `reminder:${documentId}`;
}

/** Derive the next-service reminder from a confirmed receipt. Pure and deterministic. */
export function reminderFromConfirmed(
  doc: Extract<ReceiptDocument, { status: "confirmed" }>,
): MaintenanceReminder | null {
  const { mileage, service_date } = doc.data;
  if (mileage === null || service_date === null) return null;
  return {
    id: reminderIdFor(doc.id),
    userId: doc.userId,
    sourceDocumentId: doc.id,
    dueMileage: mileage + REMINDER_INTERVAL_KM,
    lastServiceDate: service_date,
  };
}

export type ReminderStatus =
  | { kind: "ok"; kmRemaining: number }
  | { kind: "due_soon"; kmRemaining: number }
  | { kind: "overdue"; kmOver: number };

export const DUE_SOON_THRESHOLD_KM = 1_000;

export function reminderStatus(reminder: MaintenanceReminder, currentMileage: number): ReminderStatus {
  const remaining = reminder.dueMileage - currentMileage;
  if (remaining < 0) return { kind: "overdue", kmOver: -remaining };
  if (remaining <= DUE_SOON_THRESHOLD_KM) return { kind: "due_soon", kmRemaining: remaining };
  return { kind: "ok", kmRemaining: remaining };
}
