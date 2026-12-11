import type { PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { marshall } from "@aws-sdk/util-dynamodb";
import { sampleDocuments, type ReceiptConfirmed, type ReceiptDocument } from "@jodmubmib/domain";
import { toDocumentItem, toReminderItem } from "@jodmubmib/domain/table";
import { describe, expect, it, vi } from "vitest";
import { createEventBridgePublisher, relayConfirmations, type EventPublisher } from "./relay";

const [confirmed, needsReview] = sampleDocuments as [ReceiptDocument, ReceiptDocument];

/** A stream record as Lambda delivers it: the new image in DynamoDB's typed JSON. */
function record(sequenceNumber: string, item?: object) {
  return {
    eventName: item ? "MODIFY" : "REMOVE",
    dynamodb: { SequenceNumber: sequenceNumber, ...(item && { NewImage: marshall(item, { removeUndefinedValues: true }) }) },
  };
}

const expectedEvent: ReceiptConfirmed = {
  version: 1,
  userId: "user_demo",
  documentId: confirmed.id,
  serviceDate: "2026-09-14",
  mileage: 45_200,
  confirmedAt: "2026-09-14T03:15:40.000Z",
};

function publisherAccepting(...accepted: boolean[]) {
  return { publish: vi.fn<EventPublisher["publish"]>().mockResolvedValue(accepted) };
}

describe("relayConfirmations", () => {
  it("turns a confirmed document into a ReceiptConfirmed event", async () => {
    const publisher = publisherAccepting(true);
    const result = await relayConfirmations({ Records: [record("1", toDocumentItem(confirmed))] }, publisher);
    expect(result).toEqual({ published: 1, ignored: 0, failed: [] });
    expect(publisher.publish).toHaveBeenCalledWith([expectedEvent]);
  });

  it("ignores other documents, reminders and deletions", async () => {
    const reminder = toReminderItem({ id: "r", userId: "u", sourceDocumentId: "d", dueMileage: 1, lastServiceDate: "2026-01-01" });
    const publisher = publisherAccepting();
    const result = await relayConfirmations(
      { Records: [record("1", toDocumentItem(needsReview)), record("2", reminder), record("3")] },
      publisher,
    );
    expect(result).toEqual({ published: 0, ignored: 3, failed: [] });
    expect(publisher.publish).not.toHaveBeenCalled();
  });

  it("ignores a confirmed document without the fields a reminder needs", async () => {
    const noMileage = { ...confirmed, data: { ...(confirmed.status === "confirmed" && confirmed.data), mileage: null } };
    const result = await relayConfirmations({ Records: [record("1", toDocumentItem(noMileage as ReceiptDocument))] }, publisherAccepting());
    expect(result).toMatchObject({ published: 0, ignored: 1 });
  });

  it("reports the records whose events were rejected, so Lambda retries them", async () => {
    const other = { ...confirmed, id: "doc_99" } as ReceiptDocument;
    const result = await relayConfirmations(
      { Records: [record("10", toDocumentItem(confirmed)), record("11", toDocumentItem(other))] },
      publisherAccepting(true, false),
    );
    expect(result).toEqual({ published: 1, ignored: 0, failed: ["11"] });
  });

  it("throws on a batch that is not a stream batch", async () => {
    await expect(relayConfirmations({ nope: true }, publisherAccepting())).rejects.toThrow();
  });
});

describe("createEventBridgePublisher", () => {
  const events = Array.from({ length: 12 }, (_, i) => ({ ...expectedEvent, documentId: `doc_${i}` }));

  it("sends events to the bus in chunks of 10", async () => {
    const send = vi
      .fn()
      .mockImplementation(async (cmd: PutEventsCommand) => ({ Entries: cmd.input.Entries?.map((_, i) => ({ EventId: `e${i}` })) }));
    expect(await createEventBridgePublisher({ send }, "bus").publish(events)).toEqual(Array(12).fill(true));
    expect(send).toHaveBeenCalledTimes(2);
    const first = send.mock.calls[0]?.[0] as PutEventsCommand;
    expect(first.input.Entries?.length).toBe(10);
    expect(first.input.Entries?.[0]).toEqual({
      EventBusName: "bus",
      Source: "jodmubmib.receipts",
      DetailType: "ReceiptConfirmed",
      Detail: JSON.stringify(events[0]),
    });
  });

  it("reads acceptance per entry: a successful call can still reject entries", async () => {
    const send = vi.fn().mockResolvedValue({
      FailedEntryCount: 1,
      Entries: [{ EventId: "e1" }, { ErrorCode: "InternalFailure", ErrorMessage: "try again" }],
    });
    expect(await createEventBridgePublisher({ send }, "bus").publish(events.slice(0, 2))).toEqual([true, false]);
  });
});
