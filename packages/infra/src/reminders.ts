import { RECEIPT_CONFIRMED, RECEIPT_EVENTS_SOURCE } from "@jodmubmib/domain";
import { Duration } from "aws-cdk-lib";
import type * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { SqsDlq } from "aws-cdk-lib/aws-lambda-event-sources";
import type { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import type * as logs from "aws-cdk-lib/aws-logs";
import * as sqs from "aws-cdk-lib/aws-sqs";
import { Construct } from "constructs";
import { nodeFunction } from "./node-function";

/**
 * Next-service reminders (ADR 0005):
 *
 *   DynamoDB Stream (confirmed documents only) ─► relay Lambda ─► EventBridge bus: ReceiptConfirmed
 *                                                                   ├─► reminder Lambda ─► PutItem REMINDER#… if absent
 *                                                                   └─► archive (replayable)
 *
 * The relay turns storage changes into a domain event; consumers subscribe to the event and never
 * see the table's format. Every step can deliver twice, so the reminder write is conditional.
 */
export class ReminderPipeline extends Construct {
  readonly bus: events.EventBus;
  readonly relay: NodejsFunction;
  readonly reminder: NodejsFunction;
  readonly reminderLogGroup: logs.LogGroup;
  readonly deadLetterQueue: sqs.Queue;

  constructor(scope: Construct, id: string, props: { table: dynamodb.ITableV2 }) {
    super(scope, id);
    const streamArn = props.table.tableStreamArn;
    if (!streamArn) throw new Error("ReminderPipeline needs a table with a stream");

    this.bus = new events.EventBus(this, "Bus", { description: "Domain events of the JodMubMib app" });
    // Replaying archived events is safe because consumers are idempotent.
    this.bus.archive("Archive", {
      description: "Receipt events, for replay",
      eventPattern: { source: [RECEIPT_EVENTS_SOURCE] },
      retention: Duration.days(30),
    });

    this.deadLetterQueue = new sqs.Queue(this, "DeadLetterQueue", {
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    // Stream → domain event.
    this.relay = nodeFunction(this, "Relay", {
      handler: "relay/handler.ts",
      description: "Publishes ReceiptConfirmed when a document is confirmed (DynamoDB Stream → EventBridge)",
      environment: { EVENT_BUS_NAME: this.bus.eventBusName },
    }).fn;
    this.relay.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["dynamodb:DescribeStream", "dynamodb:GetRecords", "dynamodb:GetShardIterator", "dynamodb:ListStreams"],
        resources: [streamArn],
      }),
    );
    this.relay.addToRolePolicy(new iam.PolicyStatement({ actions: ["events:PutEvents"], resources: [this.bus.eventBusArn] }));
    this.relay.addEventSourceMapping("Stream", {
      eventSourceArn: streamArn,
      startingPosition: lambda.StartingPosition.LATEST,
      batchSize: 10,
      maxBatchingWindow: Duration.seconds(1),
      // Only confirmed documents reach the function: other writes cost nothing.
      filters: [
        lambda.FilterCriteria.filter({
          dynamodb: {
            NewImage: {
              entity: { S: lambda.FilterRule.isEqual("Document") },
              status: { S: lambda.FilterRule.isEqual("confirmed") },
            },
          },
        }),
      ],
      reportBatchItemFailures: true,
      bisectBatchOnError: true,
      retryAttempts: 3,
      maxRecordAge: Duration.hours(1),
      // After the retries, Lambda records the failed batch's shard and sequence numbers here.
      onFailure: new SqsDlq(this.deadLetterQueue),
    });

    // Domain event → reminder.
    const reminder = nodeFunction(this, "Reminder", {
      handler: "reminder/handler.ts",
      description: "Creates the next-service reminder for a confirmed receipt, at most once",
      environment: { TABLE_NAME: props.table.tableName },
      async: { retryAttempts: 2, deadLetterQueue: this.deadLetterQueue },
    });
    this.reminder = reminder.fn;
    this.reminderLogGroup = reminder.logGroup;
    this.reminder.addToRolePolicy(new iam.PolicyStatement({ actions: ["dynamodb:PutItem"], resources: [props.table.tableArn] }));

    new events.Rule(this, "ReceiptConfirmed", {
      description: "A receipt was confirmed: create its reminder",
      eventBus: this.bus,
      eventPattern: { source: [RECEIPT_EVENTS_SOURCE], detailType: [RECEIPT_CONFIRMED] },
      targets: [
        new targets.LambdaFunction(this.reminder, {
          maxEventAge: Duration.hours(1),
          retryAttempts: 4,
          deadLetterQueue: this.deadLetterQueue,
        }),
      ],
    });
  }
}
