import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { createDynamoReminders, recordReminder, reminderFromEvent } from "./reminder";

const tableName = process.env.TABLE_NAME;
if (!tableName) throw new Error("TABLE_NAME is not set");
const reminders = createDynamoReminders(DynamoDBDocumentClient.from(new DynamoDBClient({})), tableName);

/** EventBridge target for ReceiptConfirmed. Errors other than a malformed event are retried. */
export async function handler(event: unknown): Promise<void> {
  const reminder = reminderFromEvent(event);
  if (!reminder.ok) {
    console.warn({ msg: "ignored event", problem: reminder.error });
    return;
  }
  const outcome = await recordReminder(reminder.value, reminders);
  console.info({ msg: "recorded reminder", documentId: reminder.value.sourceDocumentId, outcome });
}
