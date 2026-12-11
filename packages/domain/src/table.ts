// Storage layout of the single DynamoDB table (docs/data-model.md). Pure string building, so it
// lives here and is shared by the AppSync resolvers (bundled into APPSYNC_JS: keep this file free
// of regex, classes and try/catch), the Lambdas and the Node scripts. Import it as
// `@jodmubmib/domain/table` from resolvers so their bundle does not pull in zod.
import type { ReceiptDocument } from "./document";

export const DOC_PREFIX = "DOC#";
export const REMINDER_PREFIX = "REMINDER#";

export function userPk(userId: string): string {
  return `USER#${userId}`;
}

export function documentSk(documentId: string): string {
  return `${DOC_PREFIX}${documentId}`;
}

export function reminderSk(sourceDocumentId: string): string {
  return `${REMINDER_PREFIX}${sourceDocumentId}`;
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
