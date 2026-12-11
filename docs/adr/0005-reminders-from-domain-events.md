# ADR 0005: Reminders from domain events (DynamoDB Streams → EventBridge)

- Status: accepted
- Date: 2026-12-11

## Context

When a user confirms a receipt, the next service is due 10,000 km after the recorded mileage.
Until now the web app derived that on every page load from all confirmed receipts. The reminder
should be stored, so that other features can react to it later (a LINE notification, an email),
and so that the home page reads one item instead of every receipt.

The confirmation is written by an AppSync JS resolver (ADR 0003). It cannot call other
services, and it should not have to know who cares about a confirmation.

## Decision

### Flow

```
AppSync confirmDocument ─► DynamoDB (status = confirmed)
  └─► Stream, filtered to confirmed documents ─► relay Lambda
        └─► EventBridge bus "ReceiptConfirmed" ─┬─► reminder Lambda ─► PutItem REMINDER#… if absent
                                                └─► archive (30 days, replayable)
```

- **The stream is the outbox.** The write and the "something happened" signal are one DynamoDB
  write, so a confirmation cannot be saved without its event, or the other way round.
- **A relay turns storage changes into a domain event.** Consumers subscribe to
  `ReceiptConfirmed` (`packages/domain/src/events.ts`): versioned, validated with zod, and
  carrying only what consumers need. They never see DynamoDB attribute maps, so the table can
  change without breaking them. A new consumer is a new rule on the bus, with no change to the
  table, the resolver or the reminder code.
- **Filtering happens before Lambda runs.** The event source mapping only passes records whose
  new image is a confirmed document. Extraction writes, reminder writes and deletions never invoke
  the relay. The relay checks again in code, so correctness does not depend on the filter.

### Idempotency at every hop

Each hop can deliver twice: the stream retries a failed batch, EventBridge delivers at least
once, and the archive can replay events weeks later. The reminder's key is derived from the
receipt, and a confirmed receipt never changes, so every delivery targets the same item.
`PutItem ... attribute_not_exists(PK)` makes all but the first a no-op.

The deployed smoke test (`pnpm --filter @jodmubmib/infra reminder-smoke`) sends the same event
to the bus twice more and checks, in the reminder function's logs, that both were recognised as
duplicates and that the table still holds one reminder per receipt.

### Reminder key: sorted by due mileage

Access pattern 7 is "the next service due", which is the reminder with the **highest due
mileage**. The first design used `REMINDER#<docId>`, which sorts by upload order: a user who
uploads an old receipt late would see the old reminder as "next". The key is now
`REMINDER#<due mileage, zero-padded to 9 digits>#<docId>`. It is still fixed by the receipt
(idempotent), and the next reminder is one `Query ... ScanIndexForward=false, Limit=1`.

### Failure handling

- **Relay:** `PutEvents` can succeed as a call while rejecting some entries, so acceptance is
  read per entry. Records whose events were rejected are returned as `batchItemFailures`, so
  Lambda retries from there; `bisectBatchOnError` isolates a bad record. After 3 retries the
  batch's position is sent to a dead-letter queue.
- **Reminder:** a malformed event (wrong source, unknown version) is logged and dropped. Other
  errors are retried by EventBridge and Lambda, then go to the same dead-letter queue.

### Least privilege

The relay can read the table's stream and put events on this bus; the reminder function can only
`PutItem` on the table. CDK assertion tests fail if either role gains another action.

## Consequences

- **The reminder is eventually consistent.** After a confirmation it appears within a few seconds
  (2.4 to 4 s measured end to end on the deployed stack, from the AppSync mutation to
  `nextReminder` returning the new reminder), not in the same request. The home page right after a confirmation can still show the previous
  reminder. That is acceptable for a maintenance reminder; the in-memory store, which has no
  pipeline, computes it synchronously with the same domain rule.
- One car per user is assumed: "highest due mileage" is only meaningful for one odometer.
  Several vehicles would put a vehicle id in the key.
- **Only real changes produce events.** DynamoDB writes no stream record for a put that changes
  nothing. The first version of the reset script deleted the reminders and rewrote the unchanged
  fixtures, expecting the pipeline to recreate the reminders; nothing arrived. The pipeline was
  right (nothing happened, so no event); the script now writes the derived reminders itself.
  Anything that rebuilds derived data must not rely on the stream.
- Deleting a receipt does not delete its reminder. There is no delete feature yet; it would
  publish its own event.

## Alternatives considered

- **Resolver writes the reminder in the same request** (an AppSync pipeline resolver or a
  transaction). Strongly consistent, but the resolver then owns every side effect of a
  confirmation, and adding a notification means changing the confirm path.
- **Stream → reminder Lambda directly**, no bus. One hop fewer, but every consumer would parse
  DynamoDB records and share the stream's limited number of readers.
- **EventBridge Pipes** instead of the relay Lambda. No code to run, but the event on the bus
  would be the raw stream record (or an input transformation of it). The relay keeps the event a
  typed domain object with a schema and tests.
