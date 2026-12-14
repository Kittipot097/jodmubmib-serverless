# ADR 0007: Working with AI coding tools: evidence decides, not the tool

- Status: accepted
- Date: 2026-12-12

## Context

Most of the code in this repo was written with Claude Code. I picked each step, reviewed every
change, and ran the deployed stack. The tool wrote code, tests, scripts and drafts of these
documents.

The tool is fast and usually right. Usually is the problem: a confident wrong answer costs more
than no answer, because it gets past review. During steps 1 to 4 I logged every place where the
tool's output turned out wrong, and what caught it. This ADR records that log and the working
rules that came out of it, so a reader can judge how much to trust code written this way.

## Decision

Seven rules, each one learned from an incident in the tables below:

1. **Small steps, each reviewed and deployed before the next.** Every step in the README's
   build table was a few commits I could read line by line. Each one was deployed and checked
   against the live stack before the next started.
2. **A claim needs evidence to point at.** A diagnosis, a "this works", or a sentence in the
   docs is accepted only when I can point at a test, a synthesised template, a log line or a
   line of code. A confident explanation is not evidence.
3. **Test where the code runs.** Resolvers are tested in AppSync's own runtime (`EvaluateCode`),
   prompts against Bedrock (the eval), and every deployed step with a smoke script against the
   real stack.
4. **Watch a new check fail once before relying on it.** A check that has never failed may not
   be checking anything.
5. **Diff everything a tool touched**, including config files and lockfiles, not only the files
   I asked it to change.
6. **Read the service documentation before designing around a managed feature.** What a
   feature appears to do and what it does can differ.
7. **Test the documentation by following it.** Setup instructions are code that nobody runs
   until someone new does: deploy from an empty account with nothing but the README.

## Where the tool misled, and what caught it

| What the tool did or claimed | What caught it | Outcome |
|---|---|---|
| Passed a plain object to the AppSync DynamoDB update helper, which generated `SET data.mileage = …`. That fails on an item that has no `data` yet. | Resolver tests in AppSync's runtime. The Node unit tests passed, because `@aws-appsync/utils` ships types only. | `operations.replace()` ([ADR 0003](0003-appsync-js-resolvers-and-iam-auth.md)) |
| Blamed a CDK type error on `TableV2` and switched to `Table`. | The same error after the switch. | The real cause was jsii-generated types versus `exactOptionalPropertyTypes`, so that flag is off in `packages/infra` only. |
| Proposed replacing the log-retention custom resource with an explicit `LogGroup`. | Reading the synthesised template: `GraphqlApi` creates its own, and the two would collide. | Reverted before deploy. |
| Planned to attach the Guardrail to the Converse call. | Bedrock's documentation: Guardrails do not evaluate `toolUse.input`, which is where the whole receipt is. | The extract Lambda calls `ApplyGuardrail` itself ([ADR 0006](0006-browser-uploads-and-guardrail.md)). |
| Wrote a first prompt that applied the Buddhist Era conversion to years that were already Gregorian (2026 → 2483) and read the document title as the garage name. | The eval: F1 0.828. | Explicit rules with examples: F1 0.900, then stopped tuning on six receipts ([ADR 0004](0004-event-driven-extraction-with-bedrock.md)). |
| Logged an already-serialised JSON string inside the structured log line. | `extract-smoke` on the deployed stack could not find the duplicate-event log (5/6). | Log objects, not strings. |
| Wrote a reset script that expected a stream record after rewriting an unchanged item. | `reminder-smoke` on the deployed stack: no reminder appeared. | DynamoDB emits nothing for an unchanged put; the seed writes reminders itself ([ADR 0005](0005-reminders-from-domain-events.md)). |
| Gave fixtures ids like `doc_01`. | The first browser upload against the deployed stack sorted last: `d` sorts after every ULID character. | Fixture ids are ULIDs made from their upload times. |
| Reset demo data straight after a confirmation. | A stray reminder after the W2 smoke run: the asynchronous reminder arrived about 2 s after the reset. | The script waits for the reminder before resetting. |
| Expected the Guardrail's built-in `PHONE` type and the Thai national-ID regex to flag different text. | `upload-smoke` on the deployed Guardrail: a national ID came back labelled `{PHONE}`. | The Thai regex label wins on overlap; a unit test pins the case. |
| Installed packages published the day before. pnpm then added a `minimumReleaseAgeExclude` entry to the workspace config without asking. This happened twice. | `git status` showed a config file nobody meant to edit. | The exclusion was removed and older releases (Next.js 16.4.6, Playwright 1.65.2) were used, so the supply-chain guard stays on. |
| Broke text contrast on purpose to prove the axe check works, with `sed` syntax that only GNU sed accepts. On macOS the file was not changed, and the check "passed". | Reading the file back. | `perl -pi` instead; the check then failed on three elements, as it should. |
| Raised Vitest's `testTimeout` for the stack-synthesis tests but not `hookTimeout`, which is where synthesis runs. | CI turned red on a README-only commit. The step had taken 6.9 s, then 9.1 s, then went over the 10 s default. | `hookTimeout: 60_000`, with the reason in the config. |
| Drafted README claims that the smoke scripts check the dead-letter queues, and that the model call lives in `adapters.ts`. | Searching the scripts and opening the file. A link checker had passed, because it only checked that the file exists. | The DLQ check is listed as a known limit; the link points at `bedrock.ts`. |
| Wrote the README's deploy command as `pnpm --filter @jodmubmib/infra deploy`. | Destroying the stack and deploying again with only the README: `pnpm deploy` is a built-in pnpm command, so the script never ran. | `run deploy`, plus the steps the README had left out (sign-in, bootstrap, the IAM confirmation, log groups that outlive `destroy`). |
| Read the `webOrigins` context with a cast to `string[]`. From the command line CDK passes context as a string, and synthesis failed. | Synthesising with `-c webOrigins=…` before putting that option in the README. | The stack parses a JSON array, a JSON string or a comma-separated list, and rejects anything that is not a bare origin, with tests. |
| Assumed S3 always answers an oversized POST with 400. It sometimes closes the connection while the body is still being sent. | `upload-smoke` on the freshly deployed stack crashed with `ECONNRESET`. | Either answer counts as a refusal, and the "nothing stored" check now looks in S3 as well as in the table. |

Six of these seventeen showed up only against the deployed stack, one only in AppSync's
runtime, and one only when deploying from scratch with nothing but the README. None of these
eight would have been caught by the unit tests alone.

## Where the tool helped

- **It found least-privilege gaps I would have missed.** The CDK L2 `addDynamoDbDataSource`
  grants `Scan`, `DeleteItem` and batch writes the API never uses. The data source is now L1,
  and the stack tests assert the exact action lists.
- **It knew the failure modes of AWS APIs.** `PutEvents` can return 200 while rejecting
  individual entries, so the relay reads each entry and reports rejected records as
  `batchItemFailures`.
- **It produced one contract instead of two.** The tool schema the model must fill is
  generated from the domain's zod schema (`z.toJSONSchema`), and the answer is parsed with the
  same schema.
- **It challenged a key design before any code existed.** A reminder key based on the receipt
  id would have picked the wrong "next service" when an older receipt was uploaded later. The
  key now starts with the zero-padded due mileage ([ADR 0005](0005-reminders-from-domain-events.md)).
- **It made verification cheap enough to do every time.** The four smoke scripts, the eval
  harness and the browser tests would each have been a day's work by hand. Because of that, rule
  3 held for every step.
- **It read the documentation when asked.** The Guardrail gap above was found by the tool, from
  the Bedrock docs, before any Guardrail code was written.

## Consequences

- Each step takes longer: deploy, run the smoke scripts, read the logs. The smoke scripts need
  AWS credentials and cost a few cents per run, so they are not part of CI. CI covers everything
  that runs without an AWS account.
- Review alone is not enough. Most of the misses above looked fine when I read them; running
  something caught them.
- The log stops at step 4. Real sign-in, a second environment and alarms would each add their
  own failure modes; the same rules would apply.
