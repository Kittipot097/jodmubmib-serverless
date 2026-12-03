import "server-only";
import { sampleDocuments, type ReceiptDocument } from "@jodmubmib/domain";

/**
 * Persistence port. W1 ships an in-memory adapter seeded with sample data;
 * W2 swaps in an AppSync/DynamoDB adapter behind the same interface.
 */
export interface DocumentStore {
  list(userId: string): Promise<ReceiptDocument[]>;
  get(userId: string, id: string): Promise<ReceiptDocument | null>;
  save(doc: ReceiptDocument): Promise<void>;
}

export function createInMemoryStore(seed: ReceiptDocument[] = sampleDocuments): DocumentStore {
  const docs = new Map(seed.map((d) => [d.id, structuredClone(d)]));
  return {
    async list(userId) {
      return [...docs.values()]
        .filter((d) => d.userId === userId)
        .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
    },
    async get(userId, id) {
      const doc = docs.get(id);
      return doc && doc.userId === userId ? structuredClone(doc) : null;
    },
    async save(doc) {
      docs.set(doc.id, structuredClone(doc));
    },
  };
}

// Module-level singleton so data survives between requests in `next dev`.
const globalForStore = globalThis as unknown as { __documentStore?: DocumentStore };
export const documentStore: DocumentStore = (globalForStore.__documentStore ??= createInMemoryStore());

/** Until auth lands, every request acts as the demo user. */
export const DEMO_USER_ID = "user_demo";
