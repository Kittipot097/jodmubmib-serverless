import { PutEventsCommand, type EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { unmarshall } from "@aws-sdk/util-dynamodb";
import {
  RECEIPT_CONFIRMED,
  RECEIPT_EVENTS_SOURCE,
  receiptConfirmed,
  type ReceiptConfirmed,
  type ReceiptDocument,
} from "@jodmubmib/domain";
import { fromDocumentItem, type DocumentItem } from "@jodmubmib/domain/table";
import { z } from "zod";

/**
 * DynamoDB Stream → domain events. The stream says "this item changed"; consumers should hear
 * "this receipt was confirmed", in a format that does not change when the table does.
 */

export interface EventPublisher {
  /** Publish the events in order; returns, per event, whether it was accepted. */
  publish(events: ReceiptConfirmed[]): Promise<boolean[]>;
}

/** The fields we use from a DynamoDB Streams batch delivered to Lambda. */
const StreamBatch = z.object({
  Records: z.array(
    z.object({
      dynamodb: z.object({
        SequenceNumber: z.string(),
        // Absent for REMOVE events. Attribute values are in DynamoDB's typed JSON ({ "S": "..." }).
        NewImage: z.record(z.string(), z.unknown()).optional(),
      }),
    }),
  ),
});

export type RelayResult = {
  published: number;
  ignored: number;
  /** Sequence numbers to report back as `batchItemFailures`, so Lambda retries from there. */
  failed: string[];
};

function confirmedDocument(image: Record<string, unknown> | undefined): Extract<ReceiptDocument, { status: "confirmed" }> | null {
  if (!image) return null;
  const item = unmarshall(image as Parameters<typeof unmarshall>[0]) as Partial<DocumentItem>;
  // The event source mapping already filters on these; checked again so the code does not depend
  // on infrastructure configuration to be correct.
  if (item.entity !== "Document" || item.status !== "confirmed") return null;
  const doc = fromDocumentItem(item as DocumentItem);
  return doc.status === "confirmed" ? doc : null;
}

export async function relayConfirmations(batch: unknown, publisher: EventPublisher): Promise<RelayResult> {
  const { Records } = StreamBatch.parse(batch);
  const pending: { sequenceNumber: string; event: ReceiptConfirmed }[] = [];
  let ignored = 0;
  for (const record of Records) {
    const doc = confirmedDocument(record.dynamodb.NewImage);
    const event = doc && receiptConfirmed(doc);
    if (event) pending.push({ sequenceNumber: record.dynamodb.SequenceNumber, event });
    else ignored++;
  }
  if (pending.length === 0) return { published: 0, ignored, failed: [] };

  const accepted = await publisher.publish(pending.map((p) => p.event));
  const failed = pending.filter((_, i) => accepted[i] !== true).map((p) => p.sequenceNumber);
  return { published: pending.length - failed.length, ignored, failed };
}

/** PutEvents accepts at most 10 entries per call. */
const PUT_EVENTS_LIMIT = 10;

/**
 * PutEvents can succeed as a call while rejecting individual entries (FailedEntryCount > 0), so
 * the result is read per entry rather than trusted as a whole.
 */
export function createEventBridgePublisher(client: Pick<EventBridgeClient, "send">, eventBusName: string): EventPublisher {
  return {
    async publish(events) {
      const accepted: boolean[] = [];
      for (let start = 0; start < events.length; start += PUT_EVENTS_LIMIT) {
        const chunk = events.slice(start, start + PUT_EVENTS_LIMIT);
        const { Entries = [] } = await client.send(
          new PutEventsCommand({
            Entries: chunk.map((event) => ({
              EventBusName: eventBusName,
              Source: RECEIPT_EVENTS_SOURCE,
              DetailType: RECEIPT_CONFIRMED,
              Detail: JSON.stringify(event),
            })),
          }),
        );
        chunk.forEach((_, i) => accepted.push(Boolean(Entries[i]?.EventId) && !Entries[i]?.ErrorCode));
      }
      return accepted;
    },
  };
}
