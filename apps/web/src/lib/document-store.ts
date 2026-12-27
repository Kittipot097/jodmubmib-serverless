import "server-only";
import {
  err,
  nextReminder,
  ok,
  reminderFromConfirmed,
  sampleDocuments,
  type MaintenanceReminder,
  type ReceiptDocument,
  type Result,
} from "@jodmubmib/domain";

import type { User } from "./auth/session";
import type { ImageType, UploadTarget } from "./upload";

export type ConfirmedDocument = Extract<ReceiptDocument, { status: "confirmed" }>;

/** This store cannot accept uploads (the in-memory store has no bucket). */
export type UploadsUnavailable = { kind: "uploads_unavailable" };

/** The stored document is no longer `needs_review`, e.g. another request confirmed it first. */
export type SaveConflict = { kind: "conflict" };

/**
 * Persistence port: one user's receipts. A store is made for a user (`documentStore`), so no
 * method takes a user id and a caller cannot reach someone else's data by passing the wrong one.
 * Two adapters implement it: in memory (no AWS needed) and AppSync (`appsync-store.ts`).
 */
export interface DocumentStore {
  /** The user's documents, newest first. */
  list(): Promise<ReceiptDocument[]>;
  /** One document, or null if it does not exist for this user. */
  get(id: string): Promise<ReceiptDocument | null>;
  /**
   * Persist a confirmation, but only if the stored document is still `needs_review`. Returns the
   * stored document, which may differ from the argument (AppSync sets `confirmedAt` server-side).
   */
  saveConfirmation(doc: ConfirmedDocument): Promise<Result<ConfirmedDocument, SaveConflict>>;
  /**
   * The next service due, or null before the first confirmation. With AppSync this is the stored
   * reminder, created asynchronously after a confirmation (ADR 0005), so it can lag by seconds.
   */
  nextReminder(): Promise<MaintenanceReminder | null>;
  /**
   * Where the browser uploads one image. The document appears in `list` once the image has
   * arrived and the extraction pipeline has picked it up (ADR 0006).
   */
  createUpload(imageType: ImageType): Promise<Result<UploadTarget, UploadsUnavailable>>;
}

/** One in-memory table shared by all users; call the result to get a user's store. */
export function createInMemoryStores(seed: ReceiptDocument[] = sampleDocuments): (userId: string) => DocumentStore {
  const docs = new Map(seed.map((d) => [d.id, structuredClone(d)]));
  return (userId) => ({
    async list() {
      return [...docs.values()]
        .filter((d) => d.userId === userId)
        .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
    },
    async get(id) {
      const doc = docs.get(id);
      return doc && doc.userId === userId ? structuredClone(doc) : null;
    },
    async saveConfirmation(doc) {
      // Same rule as the DynamoDB condition expression, so both adapters behave alike.
      const current = docs.get(doc.id);
      if (current?.userId !== userId || doc.userId !== userId || current.status !== "needs_review") return err({ kind: "conflict" });
      docs.set(doc.id, structuredClone(doc));
      return ok(structuredClone(doc));
    },
    async nextReminder() {
      // No event pipeline in memory: derive it from the confirmed receipts with the same rule.
      const reminders = [...docs.values()]
        .filter((d): d is ConfirmedDocument => d.userId === userId && d.status === "confirmed")
        .map(reminderFromConfirmed)
        .filter((r) => r !== null);
      return nextReminder(reminders);
    },
    async createUpload() {
      return err({ kind: "uploads_unavailable" });
    },
  });
}

// Module-level singleton so in-memory data survives between requests in `next dev`.
const globalForStore = globalThis as unknown as { __sampleStores?: (userId: string) => DocumentStore };

/** The user's store: AppSync for someone who signed in, the in-memory sample data otherwise. */
export async function documentStore(user: User): Promise<DocumentStore> {
  if (user.accessToken === null) return (globalForStore.__sampleStores ??= createInMemoryStores())(user.id);
  const url = process.env.APPSYNC_URL;
  if (!url) throw new Error("a signed-in user needs APPSYNC_URL");
  const [{ createAppSyncStore }, { createUserTransport }] = await Promise.all([
    import("./appsync-store"),
    import("./appsync-transport"),
  ]);
  return createAppSyncStore(createUserTransport(url, user.accessToken), user.id);
}
