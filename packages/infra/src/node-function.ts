import path from "node:path";
import { fileURLToPath } from "node:url";
import { Duration, RemovalPolicy } from "aws-cdk-lib";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { NodejsFunction, OutputFormat } from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import type * as sqs from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";

const here = path.dirname(fileURLToPath(import.meta.url));
const functionsDir = path.join(here, "..", "..", "functions");

export type NodeFunctionProps = {
  /** Handler file under packages/functions/src, e.g. "extract/handler.ts". */
  handler: string;
  description: string;
  environment: Record<string, string>;
  timeout?: Duration;
  memorySize?: number;
  /** For asynchronously invoked functions: retries, then the dead-letter queue. */
  async?: { retryAttempts: number; deadLetterQueue: sqs.IQueue };
};

/**
 * The settings every Lambda in this app shares: Node 24 on arm64, a bundled AWS SDK, JSON logs in
 * a log group with one week of retention that is deleted with the stack.
 */
export function nodeFunction(scope: Construct, id: string, props: NodeFunctionProps): { fn: NodejsFunction; logGroup: logs.LogGroup } {
  const logGroup = new logs.LogGroup(scope, `${id}Logs`, {
    retention: logs.RetentionDays.ONE_WEEK,
    removalPolicy: RemovalPolicy.DESTROY,
  });
  const fn = new NodejsFunction(scope, id, {
    description: props.description,
    entry: path.join(functionsDir, "src", props.handler),
    depsLockFilePath: path.join(functionsDir, "..", "..", "pnpm-lock.yaml"),
    runtime: lambda.Runtime.NODEJS_24_X,
    architecture: lambda.Architecture.ARM_64,
    memorySize: props.memorySize ?? 256,
    timeout: props.timeout ?? Duration.seconds(10),
    environment: props.environment,
    ...(props.async && { retryAttempts: props.async.retryAttempts, deadLetterQueue: props.async.deadLetterQueue }),
    loggingFormat: lambda.LoggingFormat.JSON,
    logGroup,
    bundling: {
      format: OutputFormat.ESM,
      target: "node24",
      minify: true,
      sourceMap: true,
      // Bundle the AWS SDK instead of using the runtime's copy, so the deployed version is the
      // tested one.
      externalModules: [],
      // Some SDK dependencies still call require(); give ESM output a require function.
      banner: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  });
  return { fn, logGroup };
}
