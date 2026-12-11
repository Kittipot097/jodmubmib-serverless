import { EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { createEventBridgePublisher, relayConfirmations } from "./relay";

const busName = process.env.EVENT_BUS_NAME;
if (!busName) throw new Error("EVENT_BUS_NAME is not set");
const publisher = createEventBridgePublisher(new EventBridgeClient({}), busName);

/**
 * DynamoDB Stream consumer (filtered to confirmed documents by the event source mapping).
 * Reports the records it could not publish, so Lambda retries from the first of them.
 */
export async function handler(batch: unknown): Promise<{ batchItemFailures: { itemIdentifier: string }[] }> {
  const result = await relayConfirmations(batch, publisher);
  console.info({ msg: "relayed stream batch", ...result });
  return { batchItemFailures: result.failed.map((itemIdentifier) => ({ itemIdentifier })) };
}
