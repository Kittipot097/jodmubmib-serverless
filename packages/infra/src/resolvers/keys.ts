// Key builders for the single table (docs/data-model.md). Shared by the AppSync resolvers,
// which are bundled into APPSYNC_JS, and by Node scripts such as the seed script.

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
