// End-to-end check of the deployed reminder pipeline: confirm a receipt through AppSync, then
// watch the reminder arrive through the stream, the relay, EventBridge and the reminder Lambda.
// Resets the demo data before and after (scripts/aws.ts seedDemoData).
//
//   pnpm --filter @jodmubmib/infra reminder-smoke
import { CloudWatchLogsClient, FilterLogEventsCommand } from "@aws-sdk/client-cloudwatch-logs";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { DEMO_IDS, RECEIPT_CONFIRMED, RECEIPT_EVENTS_SOURCE, type ReceiptConfirmed } from "@jodmubmib/domain";
import { REMINDER_PREFIX, userPk } from "@jodmubmib/domain/table";
import { graphql, REGION, seedDemoData, stackOutputs } from "./aws";

const USER = "user_demo";
const { GraphqlUrl, TableName, EventBusName, ReminderLogGroupName } = await stackOutputs();
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
const eventBridge = new EventBridgeClient({ region: REGION });
const logs = new CloudWatchLogsClient({ region: REGION });

const NEXT_REMINDER = /* GraphQL */ `
  query Next($userId: ID!) { nextReminder(userId: $userId) { sourceDocumentId dueMileage lastServiceDate } }`;
const CONFIRM = /* GraphQL */ `
  mutation Confirm($userId: ID!, $id: ID!, $data: ConfirmReceiptInput!) {
    confirmDocument(userId: $userId, id: $id, data: $data) { id confirmedAt }
  }`;

type Reminder = { sourceDocumentId: string; dueMileage: number; lastServiceDate: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let failures = 0;
function check(name: string, pass: boolean, detail = ""): void {
  if (!pass) failures++;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

async function nextReminder(): Promise<Reminder | null> {
  const res = await graphql<{ nextReminder: Reminder | null }>(GraphqlUrl, NEXT_REMINDER, { userId: USER });
  if (res.body.errors) throw new Error(JSON.stringify(res.body.errors));
  return res.body.data?.nextReminder ?? null;
}

/** Poll nextReminder until it comes from `documentId`; returns it and how long it took. */
async function waitForReminderFrom(documentId: string, since: number, timeoutMs = 30_000) {
  for (;;) {
    const reminder = await nextReminder();
    if (reminder?.sourceDocumentId === documentId) return { reminder, ms: Date.now() - since };
    if (Date.now() - since > timeoutMs) return { reminder, ms: Date.now() - since };
    await sleep(500);
  }
}

async function reminderKeys(): Promise<string[]> {
  const { Items = [] } = await ddb.send(
    new QueryCommand({
      TableName,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": userPk(USER), ":sk": REMINDER_PREFIX },
    }),
  );
  return Items.map((i) => String(i.SK));
}

async function loggedOutcomes(documentId: string, since: number): Promise<string[]> {
  const { events = [] } = await logs.send(
    new FilterLogEventsCommand({ logGroupName: ReminderLogGroupName, startTime: since, filterPattern: `"${documentId}"` }),
  );
  return events.flatMap((e) => {
    const match = /"outcome":\{"kind":"(\w+)"/.exec(e.message ?? "");
    return match?.[1] ? [match[1]] : [];
  });
}

try {
  // 1. After a reset, the next reminder is the one of the confirmed fixture (45,200 km).
  await seedDemoData(TableName);
  const seeded = await nextReminder();
  check(
    "nextReminder reads the stored reminder",
    seeded?.sourceDocumentId === DEMO_IDS.confirmed && seeded.dueMileage === 55_200,
    JSON.stringify(seeded),
  );

  // 2. Confirming the needs-review fixture at 52,310 km through the API: the pipeline creates its reminder and the
  //    next reminder moves to 62,310 km.
  const started = Date.now();
  const confirmed = await graphql<{ confirmDocument: { id: string } }>(GraphqlUrl, CONFIRM, {
    userId: USER,
    id: DEMO_IDS.needsReview,
    data: { serviceDate: "2026-11-28", garageName: "Smoke Test Garage", mileage: 52_310, items: [] },
  });
  check("confirm the needs-review fixture through AppSync", confirmed.body.data?.confirmDocument.id === DEMO_IDS.needsReview, JSON.stringify(confirmed.body.errors ?? ""));
  const moved = await waitForReminderFrom(DEMO_IDS.needsReview, started);
  check(
    "next reminder moves to 62,310 km",
    moved.reminder?.dueMileage === 62_310 && moved.reminder.lastServiceDate === "2026-11-28",
    `confirm → reminder visible in ${moved.ms} ms`,
  );

  // 3. Deliver the same event twice more, as EventBridge or an archive replay may: no new reminder.
  const keysBefore = await reminderKeys();
  const duplicate: ReceiptConfirmed = {
    version: 1,
    userId: USER,
    documentId: DEMO_IDS.needsReview,
    serviceDate: "2026-11-28",
    mileage: 52_310,
    confirmedAt: new Date().toISOString(),
  };
  const put = await eventBridge.send(
    new PutEventsCommand({
      Entries: [1, 2].map(() => ({
        EventBusName,
        Source: RECEIPT_EVENTS_SOURCE,
        DetailType: RECEIPT_CONFIRMED,
        Detail: JSON.stringify(duplicate),
      })),
    }),
  );
  check("duplicate events accepted by the bus", put.FailedEntryCount === 0);
  let outcomes: string[] = [];
  for (let i = 0; i < 20 && outcomes.filter((o) => o === "duplicate").length < 2; i++) {
    await sleep(2_000);
    outcomes = await loggedOutcomes(DEMO_IDS.needsReview, started);
  }
  check(
    "both duplicates are recognised as duplicates",
    outcomes.filter((o) => o === "duplicate").length === 2,
    `logged outcomes: ${outcomes.join(", ") || "none"}`,
  );
  const keysAfter = await reminderKeys();
  check("still exactly one reminder per receipt", JSON.stringify(keysAfter) === JSON.stringify(keysBefore), keysAfter.join(", "));
} finally {
  await seedDemoData(TableName);
  console.log("demo data reset");
}

console.log(failures === 0 ? "\nall checks passed" : `\n${failures} check(s) failed`);
process.exitCode = failures === 0 ? 0 : 1;
