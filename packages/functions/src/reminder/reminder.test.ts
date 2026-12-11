import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { reminderFor, type MaintenanceReminder } from "@jodmubmib/domain";
import { describe, expect, it, vi } from "vitest";
import { createDynamoReminders, recordReminder, reminderFromEvent, type ReminderRepo } from "./reminder";

const detail = {
  version: 1,
  userId: "user_demo",
  documentId: "doc_02",
  serviceDate: "2026-11-28",
  mileage: 52_310,
  confirmedAt: "2026-12-11T09:00:00.000Z",
};
const event = { source: "jodmubmib.receipts", "detail-type": "ReceiptConfirmed", detail };
const reminder = reminderFor({ userId: "user_demo", documentId: "doc_02", serviceDate: "2026-11-28", mileage: 52_310 });

function named(name: string): Error {
  return Object.assign(new Error(name), { name });
}

/** In-memory repo with the same "create if absent" rule as the conditional put. */
function memoryRepo(): ReminderRepo & { items: Map<string, MaintenanceReminder> } {
  const items = new Map<string, MaintenanceReminder>();
  return {
    items,
    async createIfAbsent(r) {
      if (items.has(r.id)) return false;
      items.set(r.id, r);
      return true;
    },
  };
}

describe("reminderFromEvent", () => {
  it("derives the reminder from a ReceiptConfirmed event", () => {
    expect(reminderFromEvent(event)).toEqual({ ok: true, value: { ...reminder, dueMileage: 62_310 } });
  });

  it.each([
    ["another source", { ...event, source: "aws.s3" }],
    ["another detail type", { ...event, "detail-type": "ReceiptDeleted" }],
    ["a newer event version", { ...event, detail: { ...detail, version: 2 } }],
    ["a negative mileage", { ...event, detail: { ...detail, mileage: -1 } }],
  ])("rejects %s", (_case, bad) => {
    expect(reminderFromEvent(bad)).toMatchObject({ ok: false, error: { kind: "unexpected_event" } });
  });
});

describe("recordReminder", () => {
  it("creates the reminder once, however many times the event is delivered", async () => {
    const repo = memoryRepo();
    expect(await recordReminder(reminder, repo)).toEqual({ kind: "created", reminder });
    expect(await recordReminder(reminder, repo)).toEqual({ kind: "duplicate", reminderId: "reminder:doc_02" });
    expect(await recordReminder(reminder, repo)).toEqual({ kind: "duplicate", reminderId: "reminder:doc_02" });
    expect(repo.items.size).toBe(1);
  });
});

describe("createDynamoReminders", () => {
  it("puts the reminder item only if its key is free", async () => {
    const send = vi.fn().mockResolvedValue({});
    expect(await createDynamoReminders({ send }, "T").createIfAbsent(reminder)).toBe(true);
    const put = send.mock.calls[0]?.[0];
    expect(put).toBeInstanceOf(PutCommand);
    expect(put.input).toEqual({
      TableName: "T",
      Item: { ...reminder, PK: "USER#user_demo", SK: "REMINDER#000062310#doc_02", entity: "Reminder" },
      ConditionExpression: "attribute_not_exists(PK)",
    });
  });

  it("reports an existing reminder, and rethrows other errors", async () => {
    const exists = vi.fn().mockRejectedValue(named("ConditionalCheckFailedException"));
    expect(await createDynamoReminders({ send: exists }, "T").createIfAbsent(reminder)).toBe(false);
    const throttled = vi.fn().mockRejectedValue(named("ProvisionedThroughputExceededException"));
    await expect(createDynamoReminders({ send: throttled }, "T").createIfAbsent(reminder)).rejects.toThrow();
  });
});
