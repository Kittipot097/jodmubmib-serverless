// Helpers for scripts that talk to the deployed stack. Credentials come from the default
// provider chain (`aws login`, SSO, env vars...).
import { Sha256 } from "@aws-crypto/sha256-js";
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { BatchWriteCommand, DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { reminderFromConfirmed, sampleDocuments } from "@jodmubmib/domain";
import { SignatureV4 } from "@smithy/signature-v4";
import { REMINDER_PREFIX, toDocumentItem, toReminderItem, userPk } from "@jodmubmib/domain/table";

export const REGION = "ap-southeast-1";
const STACK_NAME = "JodMubMib";

export type StackOutputs = {
  GraphqlUrl: string;
  TableName: string;
  ApiId: string;
  UploadsBucketName: string;
  GuardrailId: string;
  GuardrailVersion: string;
  ExtractLogGroupName: string;
  ExtractDeadLetterQueueUrl: string;
  EventBusName: string;
  ReminderLogGroupName: string;
  ReminderDeadLetterQueueUrl: string;
};

const OUTPUT_KEYS: (keyof StackOutputs)[] = [
  "GraphqlUrl",
  "TableName",
  "ApiId",
  "UploadsBucketName",
  "GuardrailId",
  "GuardrailVersion",
  "ExtractLogGroupName",
  "ExtractDeadLetterQueueUrl",
  "EventBusName",
  "ReminderLogGroupName",
  "ReminderDeadLetterQueueUrl",
];

export async function stackOutputs(): Promise<StackOutputs> {
  const cfn = new CloudFormationClient({ region: REGION });
  const { Stacks } = await cfn.send(new DescribeStacksCommand({ StackName: STACK_NAME }));
  const outputs = Object.fromEntries((Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]));
  for (const key of OUTPUT_KEYS) {
    if (!outputs[key]) throw new Error(`Stack output ${key} missing. Is ${STACK_NAME} deployed?`);
  }
  return outputs as StackOutputs;
}

/**
 * Reset the demo user's data to the domain fixtures (safe to rerun): delete every item in the
 * demo user's partition (receipts uploaded from the web app included), write the fixture
 * documents, and write the reminders of the confirmed fixtures directly.
 *
 * The reminders cannot be left to the pipeline: DynamoDB emits no stream record for a write that
 * changes nothing, and rewriting an unchanged fixture is exactly that.
 */
export async function seedDemoData(tableName: string): Promise<number> {
  const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
  const userIds = [...new Set(sampleDocuments.map((d) => d.userId))];
  for (const userId of userIds) {
    const keys: Record<string, unknown>[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await ddb.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: "PK = :pk",
          ExpressionAttributeValues: { ":pk": userPk(userId) },
          ProjectionExpression: "PK, SK",
          ExclusiveStartKey: start,
        }),
      );
      keys.push(...(page.Items ?? []));
      start = page.LastEvaluatedKey;
    } while (start);
    for (let i = 0; i < keys.length; i += 25) {
      const deletes = keys.slice(i, i + 25).map(({ PK, SK }) => ({ DeleteRequest: { Key: { PK, SK } } }));
      await ddb.send(new BatchWriteCommand({ RequestItems: { [tableName]: deletes } }));
    }
  }
  const reminders = sampleDocuments.flatMap((d) => (d.status === "confirmed" ? [reminderFromConfirmed(d)] : [])).filter((r) => r !== null);
  const items = [...sampleDocuments.map(toDocumentItem), ...reminders.map(toReminderItem)];
  await ddb.send(
    new BatchWriteCommand({ RequestItems: { [tableName]: items.map((Item) => ({ PutRequest: { Item } })) } }),
  );
  return sampleDocuments.length;
}

/** Wait (up to `timeoutMs`) until the reminder pipeline has written the reminder of `documentId`. */
export async function waitForReminder(tableName: string, userId: string, documentId: string, timeoutMs = 20_000): Promise<boolean> {
  const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { Items = [] } = await ddb.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
        ExpressionAttributeValues: { ":pk": userPk(userId), ":sk": REMINDER_PREFIX },
        ProjectionExpression: "SK",
        ConsistentRead: true,
      }),
    );
    if (Items.some((i) => String(i.SK).endsWith(`#${documentId}`))) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

export type GraphqlResponse<T> = {
  data?: T;
  errors?: { message: string; errorType?: string }[];
};

/** POST a GraphQL request to AppSync, signed with SigV4 unless `signed` is false. */
export async function graphql<T>(
  endpoint: string,
  query: string,
  variables: Record<string, unknown> = {},
  { signed = true } = {},
): Promise<{ status: number; body: GraphqlResponse<T> }> {
  const url = new URL(endpoint);
  const body = JSON.stringify({ query, variables });
  let headers: Record<string, string> = { host: url.hostname, "content-type": "application/json" };
  if (signed) {
    const signer = new SignatureV4({
      credentials: fromNodeProviderChain(),
      region: REGION,
      service: "appsync",
      sha256: Sha256,
    });
    const request = await signer.sign({
      method: "POST",
      protocol: url.protocol,
      hostname: url.hostname,
      path: url.pathname,
      headers,
      body,
    });
    headers = request.headers;
  }
  const res = await fetch(url, { method: "POST", headers, body });
  return { status: res.status, body: (await res.json()) as GraphqlResponse<T> };
}
