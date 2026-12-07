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
