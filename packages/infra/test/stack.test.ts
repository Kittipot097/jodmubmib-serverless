import { readFileSync } from "node:fs";
import path from "node:path";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, it } from "vitest";
import { JodMubMibStack } from "../src/stack";

let template: Template;

beforeAll(() => {
  template = Template.fromStack(new JodMubMibStack(new App(), "Test", { env: { region: "ap-southeast-1" } }));
});

describe("table", () => {
  it("uses the generic single-table keys, on-demand billing and point-in-time recovery", () => {
    template.hasResourceProperties("AWS::DynamoDB::GlobalTable", {
      KeySchema: [
        { AttributeName: "PK", KeyType: "HASH" },
        { AttributeName: "SK", KeyType: "RANGE" },
      ],
      BillingMode: "PAY_PER_REQUEST",
      Replicas: [Match.objectLike({ PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true } })],
    });
  });

  it("has no secondary index until an access pattern needs one", () => {
    template.hasResourceProperties("AWS::DynamoDB::GlobalTable", {
      GlobalSecondaryIndexes: Match.absent(),
    });
  });
});

describe("GraphQL API", () => {
  it("accepts only IAM-signed requests", () => {
    template.hasResourceProperties("AWS::AppSync::GraphQLApi", {
      AuthenticationType: "AWS_IAM",
      AdditionalAuthenticationProviders: Match.absent(),
    });
    template.resourceCountIs("AWS::AppSync::ApiKey", 0);
  });

  it("gives the data source only the DynamoDB actions the resolvers use", () => {
    template.hasResourceProperties("AWS::IAM::Policy", {
      PolicyDocument: {
        Statement: [
          Match.objectLike({ Effect: "Allow", Action: ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:UpdateItem"] }),
        ],
      },
    });
  });

  it("attaches a bundled APPSYNC_JS resolver to every root field in the schema", () => {
    const resolvers = Object.values(template.findResources("AWS::AppSync::Resolver"));
    const schema = readFileSync(path.join(import.meta.dirname, "..", "schema.graphql"), "utf8");
    const rootFields = ["Query", "Mutation"].flatMap((type) => {
      const body = schema.split(`type ${type} {`)[1]?.split("\n}")[0] ?? "";
      return [...body.matchAll(/^\s{2}(\w+)\(/gm)].map((m) => `${type}.${m[1]}`);
    });

    expect(resolvers.map((r) => `${r.Properties.TypeName}.${r.Properties.FieldName}`).sort()).toEqual(rootFields.sort());
    for (const r of resolvers) {
      expect(r.Properties.Runtime).toEqual({ Name: "APPSYNC_JS", RuntimeVersion: "1.0.0" });
      expect(r.Properties.Code).toContain('from "@aws-appsync/utils"');
      // Local modules are inlined; AppSync cannot resolve relative imports.
      expect(r.Properties.Code).not.toMatch(/from "\.\.?\//);
    }
  });
});

describe("extraction pipeline", () => {
  const extractRole = () => {
    const fns = template.findResources("AWS::Lambda::Function", { Properties: { Environment: { Variables: { MODEL_ID: Match.anyValue() } } } });
    const [fn] = Object.values(fns);
    return (fn?.Properties as { Role: { "Fn::GetAtt": [string, string] } }).Role["Fn::GetAtt"][0];
  };

  const statementsOf = (roleLogicalId: string) =>
    Object.values(template.findResources("AWS::IAM::Policy"))
      .filter((p) => JSON.stringify(p.Properties.Roles).includes(roleLogicalId))
      .flatMap((p) => p.Properties.PolicyDocument.Statement as { Action: string | string[]; Resource: unknown }[]);

  it("keeps uploads private, encrypted, TLS-only and publishing events to EventBridge", () => {
    template.hasResourceProperties("AWS::S3::Bucket", {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } }] },
    });
    template.hasResourceProperties("AWS::S3::BucketPolicy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Effect: "Deny", Action: "s3:*", Condition: { Bool: { "aws:SecureTransport": "false" } } }),
        ]),
      },
    });
    template.hasResourceProperties("Custom::S3BucketNotifications", {
      NotificationConfiguration: { EventBridgeConfiguration: {} },
    });
  });

  it("runs the extract function on Node 24 / arm64 with the Haiku 4.5 inference profile", () => {
    template.hasResourceProperties("AWS::Lambda::Function", {
      Runtime: "nodejs24.x",
      Architectures: ["arm64"],
      Environment: { Variables: { MODEL_ID: "global.anthropic.claude-haiku-4-5-20251001-v1:0" } },
    });
    template.hasResourceProperties("AWS::Lambda::EventInvokeConfig", { MaximumRetryAttempts: 2 });
  });

  it("triggers only on objects created under uploads/", () => {
    template.hasResourceProperties("AWS::Events::Rule", {
      EventPattern: {
        source: ["aws.s3"],
        "detail-type": ["Object Created"],
        detail: { object: { key: [{ prefix: "uploads/" }] } },
      },
      Targets: [Match.objectLike({ RetryPolicy: { MaximumRetryAttempts: 4, MaximumEventAgeInSeconds: 3600 }, DeadLetterConfig: Match.anyValue() })],
    });
  });

  it("gives the function exactly the actions it uses, on its own resources", () => {
    const statements = statementsOf(extractRole());
    const actions = statements.flatMap((s) => [s.Action].flat()).sort();
    expect(actions).toEqual(["bedrock:InvokeModel", "dynamodb:GetItem", "dynamodb:PutItem", "s3:GetObject", "sqs:SendMessage"]);

    const resources = JSON.stringify(statements.map((s) => s.Resource));
    expect(resources).not.toMatch(/"\*"/);
    const bedrock = statements.find((s) => s.Action === "bedrock:InvokeModel");
    expect(bedrock?.Resource).toEqual(
      expect.arrayContaining([
        expect.stringContaining("foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0"),
      ]),
    );
    const s3 = statements.find((s) => s.Action === "s3:GetObject");
    expect(JSON.stringify(s3?.Resource)).toContain("/uploads/*");
  });
});

describe("reminder pipeline", () => {
  /** IAM actions granted to the function whose environment variables are exactly `envVars`. */
  const actionsOf = (...envVars: string[]) => {
    const fns = Object.values(template.findResources("AWS::Lambda::Function")).filter((r) => {
      const vars = Object.keys((r.Properties as { Environment?: { Variables?: object } }).Environment?.Variables ?? {});
      return vars.filter((v) => v !== "NODE_OPTIONS").sort().join() === [...envVars].sort().join();
    });
    expect(fns).toHaveLength(1);
    const role = (fns[0]?.Properties as { Role: { "Fn::GetAtt": [string, string] } }).Role["Fn::GetAtt"][0];
    return Object.values(template.findResources("AWS::IAM::Policy"))
      .filter((p) => JSON.stringify(p.Properties.Roles).includes(role))
      .flatMap((p) => p.Properties.PolicyDocument.Statement as { Action: string | string[] }[])
      .flatMap((s) => [s.Action].flat())
      .sort();
  };

  it("streams new images from the table", () => {
    template.hasResourceProperties("AWS::DynamoDB::GlobalTable", { StreamSpecification: { StreamViewType: "NEW_IMAGE" } });
  });

  it("invokes the relay only for confirmed documents, with partial-batch retries and a dead-letter queue", () => {
    template.hasResourceProperties("AWS::Lambda::EventSourceMapping", {
      FilterCriteria: {
        Filters: [{ Pattern: JSON.stringify({ dynamodb: { NewImage: { entity: { S: ["Document"] }, status: { S: ["confirmed"] } } } }) }],
      },
      FunctionResponseTypes: ["ReportBatchItemFailures"],
      BisectBatchOnFunctionError: true,
      MaximumRetryAttempts: 3,
      DestinationConfig: { OnFailure: { Destination: Match.anyValue() } },
    });
  });

  it("archives receipt events and routes ReceiptConfirmed to the reminder function", () => {
    template.resourceCountIs("AWS::Events::EventBus", 1);
    template.hasResourceProperties("AWS::Events::Archive", { EventPattern: { source: ["jodmubmib.receipts"] } });
    template.hasResourceProperties("AWS::Events::Rule", {
      EventBusName: Match.anyValue(),
      EventPattern: { source: ["jodmubmib.receipts"], "detail-type": ["ReceiptConfirmed"] },
      Targets: [Match.objectLike({ RetryPolicy: { MaximumRetryAttempts: 4, MaximumEventAgeInSeconds: 3600 } })],
    });
  });

  it("gives each function only the actions it uses", () => {
    expect(actionsOf("EVENT_BUS_NAME")).toEqual([
      "dynamodb:DescribeStream",
      "dynamodb:GetRecords",
      "dynamodb:GetShardIterator",
      "dynamodb:ListStreams",
      "events:PutEvents",
      "sqs:GetQueueAttributes",
      "sqs:GetQueueUrl",
      "sqs:SendMessage",
    ]);
    expect(actionsOf("TABLE_NAME")).toEqual(["dynamodb:PutItem", "sqs:SendMessage"]);
  });
});
