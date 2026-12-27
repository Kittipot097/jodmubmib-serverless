import { readFileSync } from "node:fs";
import path from "node:path";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { beforeAll, describe, expect, it } from "vitest";
import { THAI_REGEXES } from "../src/guardrail";
import { JodMubMibStack, webOriginsFrom } from "../src/stack";

let template: Template;

beforeAll(() => {
  template = Template.fromStack(new JodMubMibStack(new App(), "Test", { env: { region: "ap-southeast-1" } }));
});

type Statement = { Action: string | string[]; Resource: unknown };

/** IAM statements of the function whose environment variables are exactly `envVars`. */
function statementsOfFunctionWithEnv(...envVars: string[]): Statement[] {
  const fns = Object.values(template.findResources("AWS::Lambda::Function")).filter((r) => {
    const vars = Object.keys((r.Properties as { Environment?: { Variables?: object } }).Environment?.Variables ?? {});
    return vars.filter((v) => v !== "NODE_OPTIONS").sort().join() === [...envVars].sort().join();
  });
  expect(fns).toHaveLength(1);
  const role = (fns[0]?.Properties as { Role: { "Fn::GetAtt": [string, string] } }).Role["Fn::GetAtt"][0];
  return Object.values(template.findResources("AWS::IAM::Policy"))
    .filter((p) => JSON.stringify(p.Properties.Roles).includes(role))
    .flatMap((p) => p.Properties.PolicyDocument.Statement as Statement[]);
}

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
  it("accepts only requests with a token from the user pool", () => {
    template.hasResourceProperties("AWS::AppSync::GraphQLApi", {
      AuthenticationType: "AMAZON_COGNITO_USER_POOLS",
      UserPoolConfig: Match.objectLike({ DefaultAction: "ALLOW", UserPoolId: Match.anyValue() }),
      AdditionalAuthenticationProviders: Match.absent(),
    });
    template.resourceCountIs("AWS::AppSync::ApiKey", 0);
  });

  it("has no field that takes a user id: the caller is always the user in the token", () => {
    const schema = readFileSync(path.join(import.meta.dirname, "..", "schema.graphql"), "utf8");
    expect(schema.replace(/#.*$/gm, "")).not.toMatch(/userId\s*:/);
    for (const r of Object.values(template.findResources("AWS::AppSync::Resolver"))) {
      expect(String(r.Properties.Code)).not.toContain("args.userId");
    }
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

  it("attaches a resolver to every root field: bundled APPSYNC_JS, except the Lambda-backed createUpload", () => {
    const all = Object.values(template.findResources("AWS::AppSync::Resolver"));
    const schema = readFileSync(path.join(import.meta.dirname, "..", "schema.graphql"), "utf8");
    const rootFields = ["Query", "Mutation"].flatMap((type) => {
      const body = schema.split(`type ${type} {`)[1]?.split("\n}")[0] ?? "";
      return [...body.matchAll(/^\s{2}(\w+)[(:]/gm)].map((m) => `${type}.${m[1]}`);
    });
    const name = (r: (typeof all)[number]) => `${r.Properties.TypeName}.${r.Properties.FieldName}`;

    expect(all.map(name).sort()).toEqual(rootFields.sort());
    const resolvers = all.filter((r) => name(r) !== "Mutation.createUpload");
    expect(resolvers).toHaveLength(all.length - 1);
    for (const r of resolvers) {
      expect(r.Properties.Runtime).toEqual({ Name: "APPSYNC_JS", RuntimeVersion: "1.0.0" });
      expect(r.Properties.Code).toContain('from "@aws-appsync/utils"');
      // Local modules are inlined; AppSync cannot resolve relative imports.
      expect(r.Properties.Code).not.toMatch(/from "\.\.?\//);
    }
  });
});

describe("sign-in", () => {
  const client = (name: string) => {
    const found = Object.entries(template.findResources("AWS::Cognito::UserPoolClient")).filter(([id]) => id.includes(name));
    expect(found).toHaveLength(1);
    return found[0]?.[1].Properties as Record<string, unknown>;
  };

  it("lets only an administrator create accounts", () => {
    template.hasResourceProperties("AWS::Cognito::UserPool", {
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
      UsernameAttributes: ["email"],
    });
  });

  it("gives the web app the code flow only, on its own addresses, without a secret", () => {
    const web = client("Web");
    expect(web).toMatchObject({
      GenerateSecret: false,
      AllowedOAuthFlows: ["code"],
      AllowedOAuthScopes: ["openid"],
      CallbackURLs: ["http://localhost:3000/auth/callback"],
      LogoutURLs: ["http://localhost:3000/sign-in"],
      EnableTokenRevocation: true,
      PreventUserExistenceErrors: "ENABLED",
    });
    // Left out, Cognito would also enable SRP password sign-in for this client.
    expect(web.ExplicitAuthFlows).toEqual(["ALLOW_REFRESH_TOKEN_AUTH"]);
  });

  it("lets the smoke scripts sign in only through the admin API, which needs AWS credentials", () => {
    const scripts = client("Scripts");
    expect(scripts.ExplicitAuthFlows).toEqual(["ALLOW_ADMIN_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]);
    expect(scripts.AllowedOAuthFlowsUserPoolClient).toBe(false);
  });
});

describe("upload", () => {
  it("resolves createUpload directly with the upload target function, which may only invoke it", () => {
    template.hasResourceProperties("AWS::AppSync::Resolver", {
      FieldName: "createUpload",
      Kind: "UNIT",
      // No code or mapping templates: a direct Lambda resolver.
      Runtime: Match.absent(),
      Code: Match.absent(),
      RequestMappingTemplate: Match.absent(),
    });
    template.hasResourceProperties("AWS::AppSync::DataSource", { Type: "AWS_LAMBDA" });
    template.hasResourceProperties("AWS::IAM::Policy", {
      PolicyDocument: { Statement: [Match.objectLike({ Action: "lambda:InvokeFunction", Resource: Match.anyValue() })] },
    });
  });

  it("lets browsers POST to the bucket from the configured origins only", () => {
    template.hasResourceProperties("AWS::S3::Bucket", {
      CorsConfiguration: { CorsRules: [Match.objectLike({ AllowedMethods: ["POST"], AllowedOrigins: ["http://localhost:3000"] })] },
    });
  });

  it("lets the signing function write under uploads/ and do nothing else", () => {
    const statements = statementsOfFunctionWithEnv("BUCKET_NAME");
    expect(statements.flatMap((s) => [s.Action].flat())).toEqual(["s3:PutObject"]);
    expect(JSON.stringify(statements[0]?.Resource)).toContain("/uploads/*");
  });
});

describe("guardrail", () => {
  const props = () => Object.values(template.findResources("AWS::Bedrock::Guardrail"))[0]?.Properties as {
    ContentPolicyConfig: { FiltersConfig: { Type: string; InputModalities: string[]; OutputStrength: string }[] };
    SensitiveInformationPolicyConfig: {
      PiiEntitiesConfig: { Type: string; Action: string }[];
      RegexesConfig: { Name: string; Pattern: string; Action: string }[];
    };
  };

  it("screens images only, for the categories available in ap-southeast-1", () => {
    template.resourceCountIs("AWS::Bedrock::Guardrail", 1);
    const filters = props().ContentPolicyConfig.FiltersConfig;
    expect(filters.map((f) => f.Type).sort()).toEqual(["HATE", "INSULTS", "SEXUAL", "VIOLENCE"]);
    for (const f of filters) {
      expect(f.InputModalities).toEqual(["IMAGE"]);
      expect(f.OutputStrength).toBe("NONE");
    }
  });

  it("masks personal data instead of blocking the receipt", () => {
    const { PiiEntitiesConfig, RegexesConfig } = props().SensitiveInformationPolicyConfig;
    expect([...PiiEntitiesConfig, ...RegexesConfig].every((e) => e.Action === "ANONYMIZE")).toBe(true);
    expect(RegexesConfig.map((r) => r.Name)).toEqual(["THAI_PHONE", "THAI_NATIONAL_ID"]);
  });

  it.each([
    ["THAI_PHONE", ["081-234-5678", "0812345678", "02-123-4567", "02 123 4567"], ["52,310 km", "1250"]],
    ["THAI_NATIONAL_ID", ["1-2345-67890-12-3", "1234567890123"], ["081-234-5678", "2026-12-10"]],
  ])("%s matches Thai formats and not mileage, prices or dates", (name, matches, misses) => {
    const pattern = new RegExp(THAI_REGEXES.find((r) => r.name === name)?.pattern ?? "^$");
    for (const m of matches) expect(m).toMatch(pattern);
    for (const m of misses) expect(m).not.toMatch(pattern);
  });

  it("pins the extract function to a published version, not the DRAFT", () => {
    template.resourceCountIs("AWS::Bedrock::GuardrailVersion", 1);
    template.hasResourceProperties("AWS::Lambda::Function", {
      Environment: {
        Variables: Match.objectLike({
          GUARDRAIL_ID: { "Fn::GetAtt": [Match.stringLikeRegexp("Guardrail"), "GuardrailId"] },
          GUARDRAIL_VERSION: { "Fn::GetAtt": [Match.stringLikeRegexp("GuardrailVersion"), "Version"] },
        }),
      },
    });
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
    expect(actions).toEqual([
      "bedrock:ApplyGuardrail",
      "bedrock:InvokeModel",
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "s3:GetObject",
      "sqs:SendMessage",
    ]);

    const resources = JSON.stringify(statements.map((s) => s.Resource));
    expect(resources).not.toMatch(/"\*"/);
    const bedrock = statements.find((s) => s.Action === "bedrock:InvokeModel");
    expect(bedrock?.Resource).toEqual(
      expect.arrayContaining([
        expect.stringContaining("foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0"),
      ]),
    );
    const guardrail = statements.find((s) => s.Action === "bedrock:ApplyGuardrail");
    expect(guardrail?.Resource).toEqual({ "Fn::GetAtt": [expect.stringMatching(/Guardrail/), "GuardrailArn"] });
    const s3 = statements.find((s) => s.Action === "s3:GetObject");
    expect(JSON.stringify(s3?.Resource)).toContain("/uploads/*");
  });
});

describe("reminder pipeline", () => {
  const actionsOf = (...envVars: string[]) =>
    statementsOfFunctionWithEnv(...envVars)
      .flatMap((s) => [s.Action].flat())
      .sort();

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

describe("webOrigins context", () => {
  it("defaults to the local web app", () => {
    expect(webOriginsFrom(undefined)).toEqual(["http://localhost:3000"]);
  });

  it("accepts an array from cdk.json and a JSON or comma-separated string from -c", () => {
    expect(webOriginsFrom(["https://a.example"])).toEqual(["https://a.example"]);
    expect(webOriginsFrom('["https://a.example","http://localhost:3000"]')).toEqual(["https://a.example", "http://localhost:3000"]);
    expect(webOriginsFrom("https://a.example, http://localhost:3000")).toEqual(["https://a.example", "http://localhost:3000"]);
  });

  it("rejects values that are not bare origins", () => {
    expect(() => webOriginsFrom([])).toThrow(/list of origins/);
    expect(() => webOriginsFrom("https://a.example/")).toThrow(/not an origin/);
    expect(() => webOriginsFrom("a.example")).toThrow(/not an origin/);
    expect(() => webOriginsFrom(42)).toThrow(/list of origins/);
  });
});
