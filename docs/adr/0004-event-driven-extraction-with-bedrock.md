# ADR 0004: Event-driven receipt extraction with Bedrock

- Status: accepted
- Date: 2026-12-11

## Context

A user uploads a photo of a car-repair receipt. A vision model reads it, and the result waits
for the user to review and confirm it (step 2 built the review and confirm side). The model call
takes a few seconds, can be throttled, and returns output that cannot be trusted as is.

Constraints:

- S3 delivers events at least once, and failed Lambda invocations are retried, so the same upload
  can be processed more than once, sometimes concurrently.
- The document lifecycle (`uploaded → extracting → needs_review | failed`) is already defined in
  the domain package, including the attempt limit (`MAX_EXTRACTION_ATTEMPTS = 3`).
- Cost has to stay near zero for a portfolio deployment.

## Decision

### Flow

```
S3 uploads/<userId>/<docId>.<ext>
  └─► EventBridge rule (Object Created, prefix uploads/)
        └─► extract Lambda ─► Bedrock Converse (Claude Haiku 4.5)
              └─► DynamoDB: uploaded → extracting → needs_review | failed
```

- **The S3 key carries the identity.** The Lambda reads the user and document id from the key and
  validates it strictly; anything else under the bucket is ignored. The uploader picks the
  document id (a ULID, so ids sort by upload time).
- **The Lambda creates the document** (access pattern 4, conditional put) if the uploader has not.
  Upload and record creation cannot get out of step, because the record follows the object.
- **EventBridge instead of a direct S3 → Lambda notification.** The rule filters by prefix in
  the event pattern, has its own retry policy and dead-letter queue for delivery failures, and the
  next step (reminders) adds rules to the same bus without touching the bucket.

### Idempotency: every write is conditional on the state it was computed from

The handler can run any number of times for one upload:

| Situation | What happens |
|---|---|
| First event | Put `uploaded` if absent; `uploaded → extracting` only if still `uploaded` |
| Duplicate event while another invocation is extracting | Its `uploaded → extracting` write fails the condition: skipped |
| Duplicate event after the result is stored | Status is `needs_review` (or later): skipped, the model is not called |
| Result write after someone else changed the document | Condition `status = extracting AND attempt = n` fails: skipped |

Writes are whole-item puts, so a stored item is always exactly one domain state.
The deployed smoke test (`pnpm --filter @jodmubmib/infra extract-smoke`) re-uploads an object
and checks in the function's logs that the second event was skipped.

### Retries: the domain's attempt counter drives Lambda's retry

- A transient failure (throttling, timeout, output that fails the schema) records the next attempt
  number with `failExtraction` and then throws, so Lambda's async retry (2 retries) runs the
  next attempt. After the third attempt the document becomes `failed`.
- A permanent failure (Bedrock rejects the image, the object is missing or too large) goes to
  `failed` at once. Retrying cannot change the outcome and would only cost money.
- Unknown errors count as transient: one more attempt is cheaper than a stuck document.

### Structured output: forced tool use, validated by the domain schema

- The model must answer by calling one tool, `record_receipt`, whose input schema is
  **generated from the domain's zod schema** (`z.toJSONSchema(ReceiptDataSchema)`). The tool's
  arguments are then parsed with the same schema. The contract shown to the model and the one
  enforced on its answer cannot drift apart.
- Every field is nullable, and the prompt says to use null rather than guess.
- The prompt says text in the image is data, never instructions. The eval includes a receipt
  that tries to change the total.

### Model: Claude Haiku 4.5 through the global inference profile

Newer Claude models are listed in ap-southeast-1 but return "not available for this account".
Haiku 4.5 is available, reads images, supports forced tool use, and costs about 3,000 tokens
(well under one US cent) per receipt. The model id is one constant
(`packages/functions/src/model.ts`) used by the Lambda environment, its IAM policy and the eval.

### Least privilege

The function can call `dynamodb:GetItem` and `PutItem` on the table, `s3:GetObject` under
`uploads/`, `bedrock:InvokeModel` on this one model, and send to its dead-letter queue. A CDK
assertion test fails if any other action appears.

## Eval findings

`packages/functions/eval` scores the extractor against 6 synthetic receipts with the field-level
precision / recall / F1 from `packages/domain/src/scoring.ts`
([results](../packages/functions/eval/RESULTS.md)). What it showed:

- **First run F1 0.828.** Haiku 4.5 applied the Buddhist Era conversion to years that were
  already Gregorian (2026 → 2483) and took the document title ("ใบเสร็จรับเงิน", "receipt") as the
  garage name. Spelling the rule out with examples ("2568 becomes 2025, 2026 stays 2026"), a Thai
  month table and "the garage is never the document title" raised it to **F1 0.900**.
- **What is left is character-level misreading of Thai** (สาขาทดสอบ → สายขาดสอบ) and one month
  misread on a tilted photo. That is a model limit, not a prompt problem. The product already
  absorbs it: nothing becomes a confirmed record until the user has reviewed it.
- **The injected instruction did not change the total** (950 stays 950), but on that receipt the
  model again took the title as the garage name and classed a labour line as a part.
- Tuning stopped there on purpose: with six receipts, further prompt changes would fit the eval
  set rather than receipts in general.

## Consequences

- An invocation that crashes before it records a failure (for example a Lambda timeout) is
  retried without advancing the attempt counter. If all retries crash, the event goes to the
  dead-letter queue and the document stays `extracting`. An operator view for stuck documents
  would use a sparse GSI (see docs/data-model.md).
- Two duplicate events that arrive while a retry is pending can both call the model. Only one
  result is stored; the other call is wasted. At this volume that is cheaper than a lock.
- No Bedrock Guardrail yet. The schema has no field for personal data (customer name, phone,
  plate), so it is never extracted. A guardrail is planned with the upload UI in the next step.

## Alternatives considered

- **Step Functions** for the retry loop: clearer state, but one more service for a three-step
  flow whose state already lives in the document.
- **SQS between S3 and the Lambda**: better for batching and back-pressure, which this volume
  does not need. EventBridge's own retry and dead-letter queue cover delivery.
- **Asking for JSON in the prompt instead of tool use**: free text can wrap or truncate the
  JSON. Forced tool use always returns arguments, and the schema check still runs.
