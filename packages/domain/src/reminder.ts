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

/** The facts a reminder is derived from; carried by the ReceiptConfirmed event. */
export type ServiceRecord = { userId: string; documentId: string; serviceDate: string; mileage: number };

/** Next-service reminder for one recorded service. Pure and deterministic. */
export function reminderFor(service: ServiceRecord): MaintenanceReminder {
  return {
    id: reminderIdFor(service.documentId),
    userId: service.userId,
    sourceDocumentId: service.documentId,
    dueMileage: service.mileage + REMINDER_INTERVAL_KM,
    lastServiceDate: service.serviceDate,
  };
}

/** Derive the next-service reminder from a confirmed receipt. */
export function reminderFromConfirmed(
  doc: Extract<ReceiptDocument, { status: "confirmed" }>,
): MaintenanceReminder | null {
  const { mileage, service_date } = doc.data;
  if (mileage === null || service_date === null) return null;
  return reminderFor({ userId: doc.userId, documentId: doc.id, serviceDate: service_date, mileage });
}

/** The reminder that matters is the one furthest along: the highest due mileage. */
export function nextReminder(reminders: MaintenanceReminder[]): MaintenanceReminder | null {
  return reminders.reduce<MaintenanceReminder | null>((best, r) => (best === null || r.dueMileage > best.dueMileage ? r : best), null);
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
