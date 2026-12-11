// Helpers for scripts that talk to the deployed stack. Credentials come from the default
// provider chain (`aws login`, SSO, env vars...).
import { Sha256 } from "@aws-crypto/sha256-js";
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { BatchWriteCommand, DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { sampleDocuments } from "@jodmubmib/domain";
import { SignatureV4 } from "@smithy/signature-v4";
import { toDocumentItem } from "@jodmubmib/domain/table";

export const REGION = "ap-southeast-1";
const STACK_NAME = "JodMubMib";

export type StackOutputs = {
  GraphqlUrl: string;
  TableName: string;
  ApiId: string;
  UploadsBucketName: string;
  ExtractLogGroupName: string;
  ExtractDeadLetterQueueUrl: string;
};

export async function stackOutputs(): Promise<StackOutputs> {
  const cfn = new CloudFormationClient({ region: REGION });
  const { Stacks } = await cfn.send(new DescribeStacksCommand({ StackName: STACK_NAME }));
  const outputs = Object.fromEntries((Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]));
  for (const key of ["GraphqlUrl", "TableName", "ApiId", "UploadsBucketName", "ExtractLogGroupName", "ExtractDeadLetterQueueUrl"]) {
    if (!outputs[key]) throw new Error(`Stack output ${key} missing. Is ${STACK_NAME} deployed?`);
  }
  return outputs as StackOutputs;
}

/** Reset the demo user's data to the domain fixtures (overwrites, so it is safe to rerun). */
export async function seedDemoData(tableName: string): Promise<number> {
  const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
  const items = sampleDocuments.map(toDocumentItem);
  await ddb.send(
    new BatchWriteCommand({ RequestItems: { [tableName]: items.map((Item) => ({ PutRequest: { Item } })) } }),
  );
  return items.length;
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
