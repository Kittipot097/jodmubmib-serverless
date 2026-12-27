/**
 * Runs the bundled resolvers in AppSync's real APPSYNC_JS runtime via the EvaluateCode API.
 * Nothing is deployed and no data is touched, but it needs AWS credentials, so it only runs
 * with APPSYNC_EVALUATE=1 (`pnpm --filter @jodmubmib/infra test:evaluate`).
 *
 * This exists because `@aws-appsync/utils` ships types only: `util` and the DynamoDB helpers
 * cannot run in Node, and the helpers' output is what reaches DynamoDB.
 */
import path from "node:path";
import { AppSyncClient, EvaluateCodeCommand } from "@aws-sdk/client-appsync";
import { DEMO_IDS, reminderFor, sampleDocuments } from "@jodmubmib/domain";
import { describe, expect, it } from "vitest";
import { bundleResolver } from "../../src/bundle";
import { documentSk, toReminderItem, userPk } from "@jodmubmib/domain/table";

const enabled = process.env.APPSYNC_EVALUATE === "1";
const client = new AppSyncClient({ region: "ap-southeast-1" });

type Evaluation = { result: unknown; error: string | undefined };

async function evaluate(
  resolver: string,
  fn: "request" | "response",
  context: { arguments: object; result?: unknown; error?: { message: string; type: string } },
  sub: string | null = "user_demo",
): Promise<Evaluation> {
  const code = bundleResolver(path.join(import.meta.dirname, "../../src/resolvers", `${resolver}.ts`));
  const out = await client.send(
    new EvaluateCodeCommand({
      runtime: { name: "APPSYNC_JS", runtimeVersion: "1.0.0" },
      code,
      function: fn,
      context: JSON.stringify({ ...context, identity: sub === null ? null : { sub } }),
    }),
  );
  if (out.error?.codeErrors?.length) throw new Error(`code error: ${JSON.stringify(out.error.codeErrors)}`);
  return {
    result: out.evaluationResult === undefined ? undefined : JSON.parse(out.evaluationResult),
    error: out.error?.message,
  };
}

const needsReview = sampleDocuments.find((d) => d.status === "needs_review");
if (needsReview?.status !== "needs_review") throw new Error("fixture missing");
const itemOf = (doc: object) => ({ ...doc, PK: userPk("user_demo"), SK: "DOC#x", entity: "Document" });

const confirmArgs = {
  id: DEMO_IDS.needsReview,
  data: {
    serviceDate: "2026-11-28",
    mileage: 52_310,
    items: [{ category: "PART", name: "Front brake pads", qty: 1, unitPrice: 2_600 }],
  },
};

describe.runIf(enabled)("APPSYNC_JS runtime", () => {
  it.each(["Query.documents", "Query.document", "Query.nextReminder", "Mutation.confirmDocument"])(
    "%s refuses a caller without an identity, and ignores a userId argument",
    async (resolver) => {
      const anonymous = await evaluate(resolver, "request", { arguments: confirmArgs }, null);
      expect(anonymous.error).toMatch(/unauthorized/i);
      const spoofed = await evaluate(resolver, "request", { arguments: { ...confirmArgs, userId: "victim" } }, "u1");
      expect(JSON.stringify(spoofed.result)).toContain(userPk("u1"));
      expect(JSON.stringify(spoofed.result)).not.toContain("victim");
    },
  );

  describe("Query.documents", () => {
    it("queries one user's partition for documents, newest first", async () => {
      const { result } = await evaluate("Query.documents", "request", { arguments: {} });
      expect(result).toMatchObject({
        operation: "Query",
        scanIndexForward: false,
        limit: 20,
        query: {
          expression: expect.stringContaining("begins_with"),
          expressionValues: expect.objectContaining({}),
        },
      });
      const values = JSON.stringify((result as { query: unknown }).query);
      expect(values).toContain(`"${userPk("user_demo")}"`);
      expect(values).toContain('"DOC#"');
    });

    it("maps items to GraphQL types and passes the page token through", async () => {
      const { result } = await evaluate("Query.documents", "response", {
        arguments: {},
        result: { items: sampleDocuments.map(itemOf), nextToken: "next" },
      });
      expect(result).toMatchObject({
        nextToken: "next",
        items: [
          { __typename: "ConfirmedDocument", id: DEMO_IDS.confirmed },
          { __typename: "NeedsReviewDocument", id: DEMO_IDS.needsReview },
          { __typename: "ExtractingDocument", id: DEMO_IDS.extracting, attempt: 1 },
        ],
      });
    });
  });

  describe("Query.document", () => {
    it("gets the item by the caller's partition and the document id", async () => {
      const { result } = await evaluate("Query.document", "request", { arguments: { id: DEMO_IDS.needsReview } }, "u1");
      expect(result).toMatchObject({
        operation: "GetItem",
        key: { PK: { S: userPk("u1") }, SK: { S: documentSk(DEMO_IDS.needsReview) } },
      });
    });

    it("returns null when the item does not exist", async () => {
      const { result, error } = await evaluate("Query.document", "response", {
        arguments: { id: "missing" },
        result: null,
      });
      expect(error).toBeUndefined();
      expect(result).toBeNull();
    });
  });

  describe("Query.nextReminder", () => {
    it("reads the last reminder key in the user's partition (highest due mileage)", async () => {
      const { result } = await evaluate("Query.nextReminder", "request", { arguments: {} });
      expect(result).toMatchObject({
        operation: "Query",
        scanIndexForward: false,
        limit: 1,
        query: { expression: expect.stringContaining("begins_with") },
      });
      const values = JSON.stringify((result as { query: unknown }).query);
      expect(values).toContain(`"${userPk("user_demo")}"`);
      expect(values).toContain('"REMINDER#"');
    });

    it("returns the reminder, or null when there is none", async () => {
      const item = toReminderItem(reminderFor({ userId: "user_demo", documentId: DEMO_IDS.needsReview, serviceDate: "2026-11-28", mileage: 52_310 }));
      const found = await evaluate("Query.nextReminder", "response", { arguments: {}, result: { items: [item] } });
      expect(found.result).toEqual({ sourceDocumentId: DEMO_IDS.needsReview, dueMileage: 62_310, lastServiceDate: "2026-11-28" });
      const none = await evaluate("Query.nextReminder", "response", { arguments: {}, result: { items: [] } });
      expect(none.result).toBeNull();
    });
  });

  describe("Mutation.confirmDocument", () => {
    it("replaces `data` whole, removes `extracted`, and only applies to needs_review items", async () => {
      const { result } = await evaluate("Mutation.confirmDocument", "request", { arguments: confirmArgs });
      const req = result as {
        operation: string;
        update: { expression: string; expressionNames: Record<string, string> };
        condition: { expression: string; expressionValues: Record<string, unknown> };
      };
      expect(req.operation).toBe("UpdateItem");
      // A nested path (SET #data.#mileage) would fail on an item that has no `data` yet.
      expect(req.update.expression).not.toMatch(/#\w+\.#/);
      expect(Object.values(req.update.expressionNames)).toEqual(
        expect.arrayContaining(["data", "status", "confirmedAt", "extracted"]),
      );
      expect(req.update.expression).toMatch(/REMOVE #\w+$/);
      expect(req.condition.expressionValues).toEqual({ ":status_eq": { S: "needs_review" } });
    });

    it("rejects input the domain would reject before touching DynamoDB", async () => {
      const { error } = await evaluate("Mutation.confirmDocument", "request", {
        arguments: { ...confirmArgs, data: { ...confirmArgs.data, mileage: -1 } },
      });
      expect(error).toBe("mileage must be 0 or more");
    });

    it("reports a failed condition as an invalid transition", async () => {
      const { error } = await evaluate("Mutation.confirmDocument", "response", {
        arguments: confirmArgs,
        result: null,
        error: { message: "The conditional request failed", type: "DynamoDB:ConditionalCheckFailedException" },
      });
      expect(error).toBe("Receipt does not exist or is not waiting for review");
    });

    it("returns the updated item as a ConfirmedDocument", async () => {
      const { result } = await evaluate("Mutation.confirmDocument", "response", {
        arguments: confirmArgs,
        result: itemOf({
          ...needsReview,
          status: "confirmed",
          data: needsReview.extracted,
          confirmedAt: "2026-12-07T00:00:00.000Z",
        }),
      });
      expect(result).toMatchObject({ __typename: "ConfirmedDocument", id: DEMO_IDS.needsReview, data: { mileage: 52_310 } });
    });
  });
});
