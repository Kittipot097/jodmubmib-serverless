import path from "node:path";
import { fileURLToPath } from "node:url";
import { CfnOutput, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import * as appsync from "aws-cdk-lib/aws-appsync";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import type { Construct } from "constructs";
import { SignIn } from "./auth";
import { bundleResolver } from "./bundle";
import { ExtractionPipeline } from "./extraction";
import { ReminderPipeline } from "./reminders";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Every resolver is a unit resolver on the table; the file name is `<Type>.<field>.ts`.
 * `actions` lists the DynamoDB calls the resolver makes, and the data source role is granted
 * exactly the union of them.
 */
const RESOLVERS = [
  { typeName: "Query", fieldName: "documents", actions: ["dynamodb:Query"] },
  { typeName: "Query", fieldName: "document", actions: ["dynamodb:GetItem"] },
  { typeName: "Query", fieldName: "nextReminder", actions: ["dynamodb:Query"] },
  { typeName: "Mutation", fieldName: "confirmDocument", actions: ["dynamodb:UpdateItem"] },
] as const;

/** The web app's address in local development, allowed when no `webOrigins` context is set. */
export const DEFAULT_WEB_ORIGINS = ["http://localhost:3000"];

/**
 * The origins allowed to POST uploads from a browser, from the `webOrigins` context. In cdk.json
 * the value is a JSON array; from the command line (`-c webOrigins=...`) CDK passes a string, so
 * a JSON array string and a comma-separated list are accepted too.
 */
export function webOriginsFrom(value: unknown): string[] {
  if (value === undefined) return DEFAULT_WEB_ORIGINS;
  const list: unknown = typeof value === "string" && value.trim().startsWith("[") ? JSON.parse(value) : value;
  const origins = typeof list === "string" ? list.split(",").map((o) => o.trim()) : list;
  if (!Array.isArray(origins) || origins.length === 0) throw new Error(`webOrigins: expected a list of origins, got ${JSON.stringify(value)}`);
  for (const origin of origins) {
    if (typeof origin !== "string" || !/^https?:\/\/[^/\s]+$/.test(origin)) {
      throw new Error(`webOrigins: ${JSON.stringify(origin)} is not an origin like https://example.com (no path or trailing slash)`);
    }
  }
  return origins as string[];
}

export class JodMubMibStack extends Stack {
  readonly table: dynamodb.TableV2;
  readonly signIn: SignIn;
  readonly api: appsync.GraphqlApi;
  readonly extraction: ExtractionPipeline;
  readonly reminders: ReminderPipeline;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    // Single table, keys from docs/data-model.md.
    this.table = new dynamodb.TableV2(this, "Table", {
      partitionKey: { name: "PK", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "SK", type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      // Feeds the reminder pipeline. NEW_IMAGE is enough: consumers react to the state reached.
      dynamoStream: dynamodb.StreamViewType.NEW_IMAGE,
      // Portfolio stack: `cdk destroy` must leave nothing billable behind.
      // A production table would use RETAIN and deletion protection.
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const webOrigins = webOriginsFrom(this.node.tryGetContext("webOrigins"));
    this.signIn = new SignIn(this, "SignIn", { webOrigins });

    this.api = new appsync.GraphqlApi(this, "Api", {
      name: "jodmubmib",
      definition: appsync.Definition.fromFile(path.join(here, "..", "schema.graphql")),
      // Signed-in users only: AppSync checks the Cognito token before any resolver runs.
      authorizationConfig: {
        defaultAuthorization: {
          authorizationType: appsync.AuthorizationType.USER_POOL,
          userPoolConfig: { userPool: this.signIn.userPool },
        },
      },
      // GraphqlApi always manages the log group through a deploy-time LogRetention function;
      // a separately declared LogGroup would collide with it.
      logConfig: { fieldLogLevel: appsync.FieldLogLevel.ERROR, retention: logs.RetentionDays.ONE_WEEK },
    });

    // L1 constructs on purpose: the L2 `addDynamoDbDataSource` always grants read/write on the
    // whole table (Scan, DeleteItem, BatchWriteItem...). This role gets only what the resolvers use.
    const tableSourceRole = new iam.Role(this, "TableSourceRole", {
      assumedBy: new iam.ServicePrincipal("appsync.amazonaws.com"),
      description: "AppSync data source for the JodMubMib table",
    });
    tableSourceRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [...new Set(RESOLVERS.flatMap((r) => r.actions))].sort(),
        resources: [this.table.tableArn],
      }),
    );
    const tableSource = new appsync.CfnDataSource(this, "TableSource", {
      apiId: this.api.apiId,
      name: "Table",
      type: "AMAZON_DYNAMODB",
      serviceRoleArn: tableSourceRole.roleArn,
      dynamoDbConfig: { tableName: this.table.tableName, awsRegion: this.region },
    });

    for (const { typeName, fieldName } of RESOLVERS) {
      const resolver = new appsync.CfnResolver(this, `${typeName}${fieldName}Resolver`, {
        apiId: this.api.apiId,
        typeName,
        fieldName,
        kind: "UNIT",
        dataSourceName: tableSource.attrName,
        runtime: { name: "APPSYNC_JS", runtimeVersion: "1.0.0" },
        code: bundleResolver(path.join(here, "resolvers", `${typeName}.${fieldName}.ts`)),
      });
      this.api.addSchemaDependency(resolver);
    }

    this.extraction = new ExtractionPipeline(this, "Extraction", {
      table: this.table,
      webOrigins,
    });

    // Mutation.createUpload signs an S3 upload policy, which needs SigV4 and therefore a Lambda:
    // APPSYNC_JS resolvers have no crypto. A direct Lambda resolver (no mapping code) passes the
    // arguments through and returns the function's result (ADR 0006).
    const uploadSourceRole = new iam.Role(this, "UploadSourceRole", {
      assumedBy: new iam.ServicePrincipal("appsync.amazonaws.com"),
      description: "AppSync data source for the upload target function",
    });
    uploadSourceRole.addToPolicy(
      new iam.PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [this.extraction.uploadTargetFunction.functionArn] }),
    );
    const uploadSource = new appsync.CfnDataSource(this, "UploadTargetSource", {
      apiId: this.api.apiId,
      name: "UploadTarget",
      type: "AWS_LAMBDA",
      serviceRoleArn: uploadSourceRole.roleArn,
      lambdaConfig: { lambdaFunctionArn: this.extraction.uploadTargetFunction.functionArn },
    });
    const createUpload = new appsync.CfnResolver(this, "MutationcreateUploadResolver", {
      apiId: this.api.apiId,
      typeName: "Mutation",
      fieldName: "createUpload",
      kind: "UNIT",
      dataSourceName: uploadSource.attrName,
    });
    this.api.addSchemaDependency(createUpload);
    this.reminders = new ReminderPipeline(this, "Reminders", { table: this.table });

    new CfnOutput(this, "GraphqlUrl", { value: this.api.graphqlUrl });
    new CfnOutput(this, "SignInUrl", { value: this.signIn.domain.baseUrl() });
    new CfnOutput(this, "UserPoolId", { value: this.signIn.userPool.userPoolId });
    new CfnOutput(this, "WebClientId", { value: this.signIn.webClient.userPoolClientId });
    new CfnOutput(this, "ScriptsClientId", { value: this.signIn.scriptsClient.userPoolClientId });
    new CfnOutput(this, "ApiId", { value: this.api.apiId });
    new CfnOutput(this, "TableName", { value: this.table.tableName });
    new CfnOutput(this, "UploadsBucketName", { value: this.extraction.bucket.bucketName });
    new CfnOutput(this, "ExtractLogGroupName", { value: this.extraction.logGroup.logGroupName });
    new CfnOutput(this, "ExtractDeadLetterQueueUrl", { value: this.extraction.deadLetterQueue.queueUrl });
    new CfnOutput(this, "GuardrailId", { value: this.extraction.guardrail.guardrailId });
    new CfnOutput(this, "GuardrailVersion", { value: this.extraction.guardrail.version });
    new CfnOutput(this, "EventBusName", { value: this.reminders.bus.eventBusName });
    new CfnOutput(this, "ReminderLogGroupName", { value: this.reminders.reminderLogGroup.logGroupName });
    new CfnOutput(this, "ReminderDeadLetterQueueUrl", { value: this.reminders.deadLetterQueue.queueUrl });
  }
}
