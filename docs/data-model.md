# Data model: access patterns first

DynamoDB tables are designed from the queries they must answer, not from the entities. This file
lists every read and write the system makes, and the key design is derived from that list.
If a new feature needs a query that is not here, add it here first, then change the keys.

Decision record: [ADR 0002](adr/0002-single-table-dynamodb.md).

## Access patterns

| # | Pattern | Who | Step | Operation |
|---|---|---|---|---|
| 1 | List a user's receipts, newest first | Web (home page) | 2 | `Query PK = USER#<userId>, SK begins_with DOC#`, descending |
| 2 | Get one receipt of a user | Web (review page) | 2 | `GetItem PK = USER#<userId>, SK = DOC#<docId>` |
| 3 | Confirm a reviewed receipt, only if it is still `needs_review` | Web (review form) | 2 | `UpdateItem` with `ConditionExpression status = needs_review` |
| 4 | Create a receipt after upload | Extract Lambda | 3 | `PutItem` with `attribute_not_exists(PK)` |
| 5 | Record extraction progress and results | Extract Lambda | 3 | `GetItem` (consistent read), then `PutItem` of the whole item with `status = :expected` (and `attempt = :n` while extracting) |
| 6 | Create the next-service reminder for a confirmed receipt, at most once | Reminder Lambda | 3 | `PutItem SK = REMINDER#<dueMileage>#<docId>` with `attribute_not_exists(PK)` |
| 7 | Get a user's next reminder (highest due mileage) | Web (home page) | 3 | `Query PK = USER#<userId>, SK begins_with REMINDER#`, descending, limit 1 |

There is no "scan all users" pattern. Every request is scoped to one user, so every key
starts with the user.

## Keys

One table, on-demand capacity, generic key names so that several entity types share it.

| Entity | PK | SK | Notes |
|---|---|---|---|
| Receipt document | `USER#<userId>` | `DOC#<docId>` | Document ids are time-ordered (ULIDs, `documentId` in `packages/domain/src/ids.ts`; the fixtures too, so real uploads sort among them), so sorting by SK sorts by upload time |
| Maintenance reminder | `USER#<userId>` | `REMINDER#<dueMileage, 9 digits>#<docId>` | Sorts by due mileage, so the next reminder is the last key (pattern 7). Derived from the confirmed receipt, which never changes, so creating the same reminder twice hits the same key (pattern 6). The first draft used `REMINDER#<docId>`, which sorts by upload order and would rank an old receipt uploaded late as "next" ([ADR 0005](adr/0005-reminders-from-domain-events.md)) |

Every item also has an `entity` attribute (`Document` or `Reminder`) so that a stream consumer can
tell items apart without parsing keys. The stream's event source mapping filters on it, so only
confirmed documents invoke the relay Lambda.

### Why the user id is in the partition key

- Patterns 1 and 7 are a single `Query` against one partition.
- **Tenant isolation is part of the key.** A request can only read the partition it names, and
  the resolver builds the key from the caller's user id. Reading another user's receipt would need
  a different user id, not just a guessed document id.
- One user produces a few receipts a month, far below the per-partition throughput limits, so
  there is no hot-partition concern.

### Document attributes

A document item holds the domain object (`ReceiptDocument` in `packages/domain`) as is:
`status`, `imageKey`, `uploadedAt`, plus the fields of its state (`attempt`, `extracted`, `data`,
`confirmedAt`, `reason`, `retryable`). Line items are stored inside the document as a list,
because they are always read with it and a receipt stays far below the 400 KB item limit.

### What is deliberately not here

- **No GSI yet.** The first draft of the plan had a GSI for "reminders that are due". The
  reminder rule is mileage based (every 10,000 km), and the current mileage is only known when
  the user sends a new receipt, so a date-ordered index would answer a question nobody asks.
  If an operator view is needed later (for example "documents stuck in `extracting`"), the
  right tool is a sparse GSI written only while an item is in that state.
- **No `scan`.** Nothing in the system needs one.

## Where each rule is enforced

| Rule | Enforced in |
|---|---|
| A receipt can only be confirmed from `needs_review` | Domain (`confirmDocument`) for a clear error, **and** the DynamoDB condition in the resolver so that two concurrent confirms cannot both win |
| Service date and mileage are required to confirm | Domain, and the GraphQL input type (`serviceDate: AWSDate!`, `mileage: Int!`) |
| A user only sees their own receipts | Partition key built from the caller's user id |
| A reminder is created at most once per receipt, however often its event is delivered or replayed | Deterministic SK + conditional put in the reminder Lambda ([ADR 0005](adr/0005-reminders-from-domain-events.md)) |
| A duplicate upload event never overwrites a newer state | Conditional puts in the extract Lambda ([ADR 0004](adr/0004-event-driven-extraction-with-bedrock.md)) |
| Extraction stops after 3 attempts | Domain (`failExtraction`), with the attempt number in the write condition |
