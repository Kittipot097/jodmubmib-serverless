import { PutCommand, type DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import {
  err,
  ok,
  RECEIPT_CONFIRMED,
  RECEIPT_EVENTS_SOURCE,
  ReceiptConfirmedSchema,
  reminderFor,
  serviceRecordOf,
  type MaintenanceReminder,
  type Result,
} from "@jodmubmib/domain";
import { toReminderItem } from "@jodmubmib/domain/table";
import { z } from "zod";
import { isConditionFailure } from "../dynamo";

export interface ReminderRepo {
  /** Store the reminder unless it already exists. False when it did. */
  createIfAbsent(reminder: MaintenanceReminder): Promise<boolean>;
}

const ReceiptConfirmedEvent = z.object({
  source: z.literal(RECEIPT_EVENTS_SOURCE),
  "detail-type": z.literal(RECEIPT_CONFIRMED),
  detail: ReceiptConfirmedSchema,
});

export type ReminderOutcome =
  | { kind: "created"; reminder: MaintenanceReminder }
  /** The same event (or a replay) arrived before: nothing to do. */
  | { kind: "duplicate"; reminderId: string };

export function reminderFromEvent(event: unknown): Result<MaintenanceReminder, { kind: "unexpected_event"; message: string }> {
  const parsed = ReceiptConfirmedEvent.safeParse(event);
  if (!parsed.success) return err({ kind: "unexpected_event", message: parsed.error.message });
  return ok(reminderFor(serviceRecordOf(parsed.data.detail)));
}

/**
 * EventBridge delivers at least once, and the bus archive can replay old events. The reminder's
 * key is derived from the receipt, so every delivery of the same event targets the same item and
 * the conditional put makes all but the first a no-op.
 */
export async function recordReminder(reminder: MaintenanceReminder, repo: ReminderRepo): Promise<ReminderOutcome> {
  return (await repo.createIfAbsent(reminder)) ? { kind: "created", reminder } : { kind: "duplicate", reminderId: reminder.id };
}

/** Access pattern 6 in docs/data-model.md. */
export function createDynamoReminders(client: Pick<DynamoDBDocumentClient, "send">, tableName: string): ReminderRepo {
  return {
    async createIfAbsent(reminder) {
      try {
        await client.send(
          new PutCommand({ TableName: tableName, Item: toReminderItem(reminder), ConditionExpression: "attribute_not_exists(PK)" }),
        );
        return true;
      } catch (error) {
        if (isConditionFailure(error)) return false;
        throw error;
      }
    },
  };
}
