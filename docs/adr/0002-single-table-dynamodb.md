# ADR 0002: One DynamoDB table, keys designed from access patterns

- Status: accepted
- Date: 2026-12-07

## Context

The system stores receipt documents and, from step 3, maintenance reminders. Every read is
scoped to one user: list my receipts, open one of my receipts, get my latest reminder. Writes
must enforce lifecycle rules under concurrency. Two clicks on "Confirm" must not both succeed,
and a retried event must not create a second reminder.

The full list of reads and writes is in [docs/data-model.md](../data-model.md). This ADR records
why the table looks the way it does.

## Decision

- **One table** with generic keys `PK` / `SK`, holding both documents and reminders.
- **`PK = USER#<userId>`** for every item. A user's data lives in one partition, so each page is
  one `Query` or `GetItem`. Tenant isolation also becomes part of the key: a request can only
  reach the partition it names.
- **`SK = DOC#<docId>`** and **`SK = REMINDER#<sourceDocId>`**. Document ids are time-ordered,
  so sorting by SK lists receipts by upload time without an index.
- **Lifecycle rules are enforced at write time with condition expressions.** Confirming uses
  `status = needs_review`, and creating a reminder uses `attribute_not_exists(PK)` on a
  deterministic key. The domain package checks the same rules first to give a clear error, but
  only the condition makes them hold when two requests race.
- **No secondary index yet.** An index is added only when a listed access pattern needs one.
- On-demand capacity and point-in-time recovery.

## Consequences

- Every query the app makes is a key lookup or a single-partition query. Latency and cost do not
  depend on how many users exist.
- Adding a query means editing the access-pattern list and possibly the keys. That step is
  deliberate: it makes new reads a design decision instead of an ad-hoc `Scan`.
- Ad-hoc analytics ("how many receipts were confirmed last week across all users") cannot run
  against this table. If needed, they belong in an export (DynamoDB to S3, queried with Athena),
  not in the serving path.
- Items are less readable in the console than one-table-per-entity, because the keys are
  prefixed strings. The `entity` attribute on each item partly offsets that.

## Alternatives considered

- **A table per entity (`documents`, `reminders`).** Simpler to read, and with only two entities
  the gain from single-table is modest. Rejected because the step 3 event flow works better with
  one table: a single DynamoDB stream carries every change, and a future "home page" query can
  read documents and the latest reminder from one partition.
- **A GSI for due reminders.** In the first draft of the plan. Dropped because the reminder rule
  is mileage based, and no query asks "which reminders are due by date".
- **Relational storage (Aurora Serverless / RDS).** It would fit the data, but the access
  patterns are all simple key lookups, and DynamoDB is cheaper when idle, which matters for a
  low-traffic app. The job this project targets also uses DynamoDB.
