/**
 * End-to-end check against the deployed API: resets the demo data, then exercises every
 * access pattern from docs/data-model.md through AppSync with real SigV4 signing.
 * Usage: pnpm --filter @jodmubmib/infra smoke
 */
import assert from "node:assert/strict";
import { DEMO_IDS } from "@jodmubmib/domain";
import { graphql, seedDemoData, stackOutputs, waitForReminder } from "./aws";

const { GraphqlUrl, TableName } = await stackOutputs();
await seedDemoData(TableName);

const LIST = /* GraphQL */ `
  query List($userId: ID!) {
    documents(userId: $userId) { items { __typename id } nextToken }
  }`;
const GET = /* GraphQL */ `
  query Get($userId: ID!, $id: ID!) {
    document(userId: $userId, id: $id) {
      __typename id
      ... on NeedsReviewDocument { extracted { mileage garageName items { category name } } }
    }
  }`;
const CONFIRM = /* GraphQL */ `
  mutation Confirm($userId: ID!, $id: ID!, $data: ConfirmReceiptInput!) {
    confirmDocument(userId: $userId, id: $id, data: $data) {
      __typename id confirmedAt data { serviceDate mileage garageName items { category name } }
    }
  }`;

const checks: [string, () => Promise<void>][] = [
  ["unsigned requests are rejected", async () => {
    const res = await graphql(GraphqlUrl, LIST, { userId: "user_demo" }, { signed: false });
    assert.equal(res.status, 401);
  }],
  ["1. list a user's receipts, newest first", async () => {
    const res = await graphql<{ documents: { items: { __typename: string; id: string }[] } }>(GraphqlUrl, LIST, { userId: "user_demo" });
    assert.deepEqual(res.body.errors, undefined);
    assert.deepEqual(res.body.data?.documents.items.map((d) => `${d.id}:${d.__typename}`), [
      `${DEMO_IDS.extracting}:ExtractingDocument`,
      `${DEMO_IDS.needsReview}:NeedsReviewDocument`,
      `${DEMO_IDS.confirmed}:ConfirmedDocument`,
    ]);
  }],
  ["2. get one receipt, with state-specific fields", async () => {
    const res = await graphql<{ document: { __typename: string; extracted: { mileage: number } } }>(GraphqlUrl, GET, { userId: "user_demo", id: DEMO_IDS.needsReview });
    assert.equal(res.body.data?.document.__typename, "NeedsReviewDocument");
    assert.equal(res.body.data?.document.extracted.mileage, 52_310);
  }],
  ["2. another user cannot read it", async () => {
    const res = await graphql<{ document: null }>(GraphqlUrl, GET, { userId: "someone_else", id: DEMO_IDS.needsReview });
    assert.equal(res.body.data?.document, null);
  }],
  ["3. confirm a receipt that needs review", async () => {
    const res = await graphql<{ confirmDocument: { __typename: string; data: { mileage: number; garageName: string } } }>(GraphqlUrl, CONFIRM, {
      userId: "user_demo",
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
    const res = await graphql(GraphqlUrl, CONFIRM, {
      userId: "user_demo",
      id: DEMO_IDS.needsReview,
      data: { serviceDate: "2026-11-28", mileage: 52_310, items: [] },
    });
    assert.equal(res.body.errors?.[0]?.errorType, "InvalidTransition");
  }],
  ["3. invalid input is rejected before DynamoDB", async () => {
    const res = await graphql(GraphqlUrl, CONFIRM, {
      userId: "user_demo",
      id: DEMO_IDS.extracting,
      data: { serviceDate: "2026-11-28", mileage: -5, items: [] },
    });
    assert.equal(res.body.errors?.[0]?.errorType, "ValidationError");
  }],
];

let failed = 0;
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
// arrives after the reset and leaves a reminder for a receipt that is back to needs_review.
await waitForReminder(TableName, "user_demo", DEMO_IDS.needsReview);
await seedDemoData(TableName); // leave the demo data as it was
console.log(failed === 0 ? "\nAll checks passed; demo data reset." : `\n${failed} check(s) failed.`);
process.exitCode = failed === 0 ? 0 : 1;
