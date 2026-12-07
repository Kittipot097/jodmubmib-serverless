import { App, Tags } from "aws-cdk-lib";
import { JodMubMibStack } from "../src/stack";

const app = new App();
new JodMubMibStack(app, "JodMubMib", {
  // Account comes from the CLI credentials at deploy time; the region is fixed.
  env: { region: "ap-southeast-1" },
  description: "JodMubMib serverless: DynamoDB single table + AppSync GraphQL API",
});
Tags.of(app).add("project", "jodmubmib-serverless");
