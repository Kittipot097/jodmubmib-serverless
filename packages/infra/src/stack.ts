import path from "node:path";
import { fileURLToPath } from "node:url";
import { CfnOutput, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import * as appsync from "aws-cdk-lib/aws-appsync";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import type { Construct } from "constructs";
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

export class JodMubMibStack extends Stack {
  readonly table: dynamodb.TableV2;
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

    this.api = new appsync.GraphqlApi(this, "Api", {
      name: "jodmubmib",
      definition: appsync.Definition.fromFile(path.join(here, "..", "schema.graphql")),
      // IAM only: no API keys. Callers are server-side and sign requests with SigV4.
      authorizationConfig: {
        defaultAuthorization: { authorizationType: appsync.AuthorizationType.IAM },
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
      webOrigins: (this.node.tryGetContext("webOrigins") as string[] | undefined) ?? ["http://localhost:3000"],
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
