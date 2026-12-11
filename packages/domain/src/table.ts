// Storage layout of the single DynamoDB table (docs/data-model.md). Pure string building, so it
// lives here and is shared by the AppSync resolvers (bundled into APPSYNC_JS: keep this file free
// of regex, classes and try/catch), the Lambdas and the Node scripts. Import it as
// `@jodmubmib/domain/table` from resolvers so their bundle does not pull in zod.
import type { ReceiptDocument } from "./document";
import type { MaintenanceReminder } from "./reminder";

export const DOC_PREFIX = "DOC#";
export const REMINDER_PREFIX = "REMINDER#";

export function userPk(userId: string): string {
  return `USER#${userId}`;
}

export function documentSk(documentId: string): string {
  return `${DOC_PREFIX}${documentId}`;
}

/** Digits in the zero-padded mileage of a reminder key: up to 999,999,999 km. */
const MILEAGE_DIGITS = 9;

/**
 * `REMINDER#<due mileage, zero-padded>#<docId>`. Sorting by SK sorts by due mileage, so the next
 * reminder is the last one (access pattern 7). The key is fixed by the confirmed receipt, whose
 * data never changes, so creating it twice hits the same key (access pattern 6).
 */
export function reminderSk(dueMileage: number, sourceDocumentId: string): string {
  const digits = String(dueMileage);
  if (digits.length > MILEAGE_DIGITS || dueMileage < 0 || Math.floor(dueMileage) !== dueMileage) {
    throw new Error(`dueMileage out of range: ${dueMileage}`);
  }
  return `${REMINDER_PREFIX}${"000000000".slice(digits.length)}${digits}#${sourceDocumentId}`;
}

export type TableKey = { PK: string; SK: string };

/** A document item is the domain object plus its keys. */
export type DocumentItem = ReceiptDocument & TableKey & { entity: "Document" };

export function toDocumentItem(doc: ReceiptDocument): DocumentItem {
  return { ...doc, PK: userPk(doc.userId), SK: documentSk(doc.id), entity: "Document" };
}

/** Item → domain object: drop the storage-only attributes. */
export function fromDocumentItem(item: DocumentItem): ReceiptDocument {
  const { PK: _pk, SK: _sk, entity: _entity, ...doc } = item;
  return doc;
}

/** A reminder item is the domain reminder plus its keys. */
export type ReminderItem = MaintenanceReminder & TableKey & { entity: "Reminder" };

export function toReminderItem(reminder: MaintenanceReminder): ReminderItem {
  return {
    ...reminder,
    PK: userPk(reminder.userId),
    SK: reminderSk(reminder.dueMileage, reminder.sourceDocumentId),
    entity: "Reminder",
  };
}
