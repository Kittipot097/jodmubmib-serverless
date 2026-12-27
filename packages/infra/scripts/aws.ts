// Helpers for scripts that talk to the deployed stack. Credentials come from the default
// provider chain (`aws login`, SSO, env vars...).
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { BatchWriteCommand, DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { reminderFromConfirmed, sampleDocuments } from "@jodmubmib/domain";
import { REMINDER_PREFIX, toDocumentItem, toReminderItem, userPk } from "@jodmubmib/domain/table";

export const REGION = "ap-southeast-1";
const STACK_NAME = "JodMubMib";

export type StackOutputs = {
  GraphqlUrl: string;
  TableName: string;
  UserPoolId: string;
  ScriptsClientId: string;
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
  "UserPoolId",
  "ScriptsClientId",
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

/** Delete every item in one user's partition (receipts and reminders). */
export async function deleteUserData(tableName: string, userId: string): Promise<void> {
  const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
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

/**
 * Give a user the domain's sample receipts, replacing whatever they had, and write the reminders
 * of the confirmed ones directly.
 *
 * The reminders cannot be left to the pipeline: DynamoDB emits no stream record for a write that
 * changes nothing, and rewriting an unchanged fixture is exactly that.
 */
export async function seedSampleData(tableName: string, userId: string): Promise<number> {
  await deleteUserData(tableName, userId);
  const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
  const docs = sampleDocuments.map((d) => ({ ...d, userId }));
  const reminders = docs.flatMap((d) => (d.status === "confirmed" ? [reminderFromConfirmed(d)] : [])).filter((r) => r !== null);
  const items = [...docs.map(toDocumentItem), ...reminders.map(toReminderItem)];
  await ddb.send(
    new BatchWriteCommand({ RequestItems: { [tableName]: items.map((Item) => ({ PutRequest: { Item } })) } }),
  );
  return docs.length;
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

/** POST a GraphQL request to AppSync as the user the access token belongs to, or as nobody. */
export async function graphql<T>(
  endpoint: string,
  accessToken: string | null,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<{ status: number; body: GraphqlResponse<T> }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (accessToken !== null) headers.authorization = accessToken;
  const res = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ query, variables }) });
  return { status: res.status, body: (await res.json()) as GraphqlResponse<T> };
}
