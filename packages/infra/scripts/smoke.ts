/**
 * End-to-end check against the deployed API: signs in two temporary users, then exercises every
 * access pattern from docs/data-model.md through AppSync and checks that neither can reach the
 * other's receipts.
 * Usage: pnpm --filter @jodmubmib/infra smoke
 */
import assert from "node:assert/strict";
import { DEMO_IDS } from "@jodmubmib/domain";
import { graphql, seedSampleData, stackOutputs, waitForReminder } from "./aws";
import { withTestUsers } from "./test-user";

const outputs = await stackOutputs();
const { GraphqlUrl, TableName } = outputs;

const LIST = /* GraphQL */ `
  query List {
    documents { items { __typename id } nextToken }
  }`;
const GET = /* GraphQL */ `
  query Get($id: ID!) {
    document(id: $id) {
      __typename id
      ... on NeedsReviewDocument { extracted { mileage garageName items { category name } } }
    }
  }`;
const CONFIRM = /* GraphQL */ `
  mutation Confirm($id: ID!, $data: ConfirmReceiptInput!) {
    confirmDocument(id: $id, data: $data) {
      __typename id confirmedAt data { serviceDate mileage garageName items { category name } }
    }
  }`;

let failed = 0;
await withTestUsers(outputs, 2, async (alice, bob) => {
  await seedSampleData(TableName, alice.id);

  const checks: [string, () => Promise<void>][] = [
    ["requests without a token are rejected", async () => {
      const res = await graphql(GraphqlUrl, null, LIST);
      assert.equal(res.status, 401);
    }],
    ["1. list a user's receipts, newest first", async () => {
      const res = await graphql<{ documents: { items: { __typename: string; id: string }[] } }>(GraphqlUrl, alice.accessToken, LIST);
      assert.deepEqual(res.body.errors, undefined);
      assert.deepEqual(res.body.data?.documents.items.map((d) => `${d.id}:${d.__typename}`), [
        `${DEMO_IDS.extracting}:ExtractingDocument`,
        `${DEMO_IDS.needsReview}:NeedsReviewDocument`,
        `${DEMO_IDS.confirmed}:ConfirmedDocument`,
      ]);
    }],
    ["2. get one receipt, with state-specific fields", async () => {
      const res = await graphql<{ document: { __typename: string; extracted: { mileage: number } } }>(GraphqlUrl, alice.accessToken, GET, { id: DEMO_IDS.needsReview });
      assert.equal(res.body.data?.document.__typename, "NeedsReviewDocument");
      assert.equal(res.body.data?.document.extracted.mileage, 52_310);
    }],
    ["2. another user cannot read it", async () => {
      const res = await graphql<{ document: null }>(GraphqlUrl, bob.accessToken, GET, { id: DEMO_IDS.needsReview });
      assert.deepEqual(res.body.errors, undefined);
      assert.equal(res.body.data?.document, null);
      const list = await graphql<{ documents: { items: unknown[] } }>(GraphqlUrl, bob.accessToken, LIST);
      assert.deepEqual(list.body.data?.documents.items, []);
    }],
    ["3. another user cannot confirm it", async () => {
      const res = await graphql(GraphqlUrl, bob.accessToken, CONFIRM, {
        id: DEMO_IDS.needsReview,
        data: { serviceDate: "2026-11-28", mileage: 1, items: [] },
      });
      assert.equal(res.body.errors?.[0]?.errorType, "InvalidTransition");
    }],
    ["a userId argument is refused by the schema", async () => {
      const res = await graphql(GraphqlUrl, bob.accessToken, `query { documents(userId: "${alice.id}") { nextToken } }`);
      assert.ok(res.body.errors?.length);
      assert.equal(res.body.data ?? null, null);
    }],
    ["3. confirm a receipt that needs review", async () => {
      const res = await graphql<{ confirmDocument: { __typename: string; data: { mileage: number; garageName: string } } }>(GraphqlUrl, alice.accessToken, CONFIRM, {
        id: DEMO_IDS.needsReview,
        data: {
          serviceDate: "2026-11-28",
          garageName: "Somchai Auto Service",
          mileage: 52_310,
          totalAmount: 3_400,
          items: [{ category: "PART", name: "Front brake pads", qty: 1, unitPrice: 2_600 }],
        },
      });
      assert.deepEqual(res.body.errors, undefined);
      assert.equal(res.body.data?.confirmDocument.__typename, "ConfirmedDocument");
      assert.equal(res.body.data?.confirmDocument.data.garageName, "Somchai Auto Service");
    }],
    ["3. confirming twice fails with InvalidTransition", async () => {
      const res = await graphql(GraphqlUrl, alice.accessToken, CONFIRM, {
        id: DEMO_IDS.needsReview,
        data: { serviceDate: "2026-11-28", mileage: 52_310, items: [] },
      });
      assert.equal(res.body.errors?.[0]?.errorType, "InvalidTransition");
    }],
    ["3. invalid input is rejected before DynamoDB", async () => {
      const res = await graphql(GraphqlUrl, alice.accessToken, CONFIRM, {
        id: DEMO_IDS.extracting,
        data: { serviceDate: "2026-11-28", mileage: -5, items: [] },
      });
      assert.equal(res.body.errors?.[0]?.errorType, "ValidationError");
    }],
  ];

  for (const [name, run] of checks) {
    try {
      await run();
      console.log(`✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`✗ ${name}\n  ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // The confirmation above starts the reminder pipeline (ADR 0005). Let its write land first, or it
  // arrives after the clean-up and leaves a reminder for a user that no longer exists.
  await waitForReminder(TableName, alice.id, DEMO_IDS.needsReview);
});
console.log(failed === 0 ? "\nAll checks passed." : `\n${failed} check(s) failed.`);
process.exitCode = failed === 0 ? 0 : 1;
