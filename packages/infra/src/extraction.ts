import { EXTRACTION_FOUNDATION_MODEL, EXTRACTION_MODEL_ID } from "@jodmubmib/functions/model";
import { Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import type * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import type { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import type * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as sqs from "aws-cdk-lib/aws-sqs";
import { Construct } from "constructs";
import { ReceiptGuardrail } from "./guardrail";
import { nodeFunction } from "./node-function";

/** Must match UPLOAD_PREFIX in packages/functions/src/extract/upload.ts. */
const UPLOAD_PREFIX = "uploads/";

export type ExtractionPipelineProps = {
  table: dynamodb.ITableV2;
  /** Browser origins allowed to POST images straight to the bucket (S3 CORS). */
  webOrigins: string[];
};

/**
 * Receipt extraction (ADR 0004, ADR 0006):
 *
 *   createUpload (AppSync → Lambda) ─► presigned POST ─► browser uploads to S3
 *   S3 uploads/<userId>/<docId>.<ext> ─► EventBridge rule ─► extract Lambda
 *        ─► Guardrail (image) ─► Bedrock (Converse) ─► Guardrail (mask text)
 *        └─► DynamoDB: uploaded → extracting → needs_review | failed
 *
 * Failed attempts are retried by Lambda's async retry (2 retries = 3 attempts, the domain's
 * MAX_EXTRACTION_ATTEMPTS). Events that still fail land in a dead-letter queue.
 */
export class ExtractionPipeline extends Construct {
  readonly bucket: s3.Bucket;
  readonly function: NodejsFunction;
  readonly deadLetterQueue: sqs.Queue;
  readonly logGroup: logs.LogGroup;
  readonly guardrail: ReceiptGuardrail;
  /** Direct Lambda resolver for Mutation.createUpload. */
  readonly uploadTargetFunction: NodejsFunction;

  constructor(scope: Construct, id: string, props: ExtractionPipelineProps) {
    super(scope, id);
    const { region, account } = Stack.of(this);

    this.bucket = new s3.Bucket(this, "Uploads", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      eventBridgeEnabled: true,
      lifecycleRules: [{ abortIncompleteMultipartUploadAfter: Duration.days(1) }],
      // The browser POSTs the image directly (presigned POST); nothing else is allowed cross-origin.
      cors: [{ allowedMethods: [s3.HttpMethods.POST], allowedOrigins: props.webOrigins, allowedHeaders: ["*"], maxAge: 3000 }],
      // Portfolio stack: `cdk destroy` must leave nothing billable behind.
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    this.deadLetterQueue = new sqs.Queue(this, "DeadLetterQueue", {
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    this.guardrail = new ReceiptGuardrail(this, "Guardrail");

    const extract = nodeFunction(this, "Function", {
      handler: "extract/handler.ts",
      description: "Reads an uploaded receipt image with Bedrock and stores the result for review",
      memorySize: 512,
      // Above the Bedrock client timeout (45 s), so a slow call is recorded as a failed attempt.
      timeout: Duration.seconds(60),
      environment: {
        TABLE_NAME: props.table.tableName,
        BUCKET_NAME: this.bucket.bucketName,
        MODEL_ID: EXTRACTION_MODEL_ID,
        GUARDRAIL_ID: this.guardrail.guardrailId,
        GUARDRAIL_VERSION: this.guardrail.version,
      },
      async: { retryAttempts: 2, deadLetterQueue: this.deadLetterQueue },
    });
    this.function = extract.fn;
    this.logGroup = extract.logGroup;

    // Least privilege, written out instead of `grantReadWriteData` (which adds Scan, Delete, Batch*).
    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["dynamodb:GetItem", "dynamodb:PutItem"],
        resources: [props.table.tableArn],
      }),
    );
    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [this.bucket.arnForObjects(`${UPLOAD_PREFIX}*`)],
      }),
    );
    // A global inference profile routes to the model in any commercial Region, so the policy
    // names the profile plus the foundation model in every Region (and the Region-less ARN).
    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["bedrock:InvokeModel"],
        resources: [
          `arn:aws:bedrock:${region}:${account}:inference-profile/${EXTRACTION_MODEL_ID}`,
          `arn:aws:bedrock:*::foundation-model/${EXTRACTION_FOUNDATION_MODEL}`,
          `arn:aws:bedrock:::foundation-model/${EXTRACTION_FOUNDATION_MODEL}`,
        ],
      }),
    );

    this.function.addToRolePolicy(
      new iam.PolicyStatement({ actions: ["bedrock:ApplyGuardrail"], resources: [this.guardrail.guardrailArn] }),
    );

    // Signs upload policies. A presigned POST acts with the signer's permissions, so this role
    // may write under uploads/ and nothing else; the policy itself pins key, type and size.
    this.uploadTargetFunction = nodeFunction(this, "UploadTarget", {
      handler: "upload-target/handler.ts",
      description: "Signs a presigned POST for one receipt image (Mutation.createUpload)",
      environment: { BUCKET_NAME: this.bucket.bucketName },
    }).fn;
    this.uploadTargetFunction.addToRolePolicy(
      new iam.PolicyStatement({ actions: ["s3:PutObject"], resources: [this.bucket.arnForObjects(`${UPLOAD_PREFIX}*`)] }),
    );

    new events.Rule(this, "UploadCreated", {
      description: "Receipt image uploaded",
      eventPattern: {
        source: ["aws.s3"],
        detailType: ["Object Created"],
        detail: {
          bucket: { name: [this.bucket.bucketName] },
          object: { key: events.Match.prefix(UPLOAD_PREFIX) },
        },
      },
      targets: [
        new targets.LambdaFunction(this.function, {
          maxEventAge: Duration.hours(1),
          retryAttempts: 4,
          // Events that EventBridge could not deliver at all.
          deadLetterQueue: this.deadLetterQueue,
        }),
      ],
    });
  }
}
