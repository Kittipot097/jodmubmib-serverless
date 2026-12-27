# JodMubMib Serverless

Photograph a car-repair receipt, let AI read it, confirm the result, and get a reminder when
your next service is due.

This repo is a serverless rebuild of one slice of [JodMubMib](#background), a LINE bot + web app I
built on Next.js and Supabase. Here the same product slice runs on AWS (CDK, AppSync, DynamoDB,
Lambda, EventBridge, Bedrock), built one small vertical step at a time, with each design decision
written down as an [ADR](#decisions).

**In short**

- A typed domain model in plain TypeScript is shared by the web app, the Lambdas and the
  infrastructure tests. Errors are values and a receipt's lifecycle is a discriminated union.
- AppSync with JavaScript resolvers over one DynamoDB table. The keys come from a written list of
  access patterns, and every lifecycle rule is enforced again by a condition expression at
  write time.
- Event-driven extraction with Bedrock that survives duplicate events. The model's output is
  parsed with the same zod schema as the rest of the app, scored by an eval (F1 0.900 on 6
  synthetic receipts), and wrapped in a Bedrock Guardrail.
- Domain events from DynamoDB Streams to EventBridge, with idempotent consumers and dead-letter
  queues.
- Each deployed step has a smoke script that checks it against the real stack, and the ADRs
  record the numbers measured there.
- CI checks lint, strict types, unit tests with coverage thresholds, CDK assertions, and keyboard
  plus axe (WCAG 2.2 AA) checks in a real browser.

## Architecture

```mermaid
flowchart LR
  browser(["Browser"])

  subgraph web["Next.js 16 · App Router"]
    rsc["Server Components<br/>receipt list, review page"]
    actions["Server Actions<br/>confirm, start upload"]
  end

  subgraph aws["AWS · one CDK stack"]
    api["AppSync GraphQL<br/>Cognito auth, JS resolvers"]
    sign["λ upload-target<br/>signs a presigned POST"]
    s3[("S3<br/>uploads/")]
    s3events["EventBridge<br/>default bus"]
    extract["λ extract"]
    guardrail{{"Bedrock Guardrail"}}
    model["Bedrock<br/>Claude Haiku 4.5"]
    table[("DynamoDB<br/>single table")]
    relay["λ relay"]
    bus["EventBridge app bus<br/>ReceiptConfirmed v1, archived"]
    reminder["λ reminder"]
    dlq[["SQS dead-letter queues"]]
  end

  browser --> rsc & actions
  rsc -- "queries, user's token" --> api
  actions -- "confirmDocument, createUpload" --> api
  api -- "JS resolvers" --> table
  api -- "createUpload" --> sign
  browser -- "photo, presigned POST" --> s3
  s3 -- "Object Created" --> s3events --> extract
  extract -- "screen image, mask PII" --> guardrail
  extract -- "forced tool use" --> model
  extract -- "conditional writes" --> table
  table -- "stream, confirmed only" --> relay --> bus --> reminder
  reminder -- "idempotent put" --> table
  extract & relay & reminder -.-> dlq
```

The image never passes through the Next.js server: the server asks AppSync for a presigned
POST, and the browser sends the photo straight to S3. The web app talks to AWS only through
AppSync, behind a `DocumentStore` port
([`apps/web/src/lib/document-store.ts`](apps/web/src/lib/document-store.ts)). Its two adapters
are AppSync (requests carry the signed-in user's token) and in-memory sample data, and both enforce the same
rule: a confirmation is saved only if the receipt is still waiting for review.

### One receipt, end to end

```mermaid
sequenceDiagram
  actor user as User
  participant web as Next.js
  participant api as AppSync
  participant s3 as S3
  participant extract as λ extract
  participant bedrock as Bedrock
  participant db as DynamoDB
  participant events as relay → EventBridge → λ reminder

  user->>web: choose a photo (resized to JPEG in the browser, metadata dropped)
  web->>api: createUpload
  api-->>web: presigned POST (key, content type and size pinned)
  user->>s3: POST the photo
  s3-)extract: Object Created, via EventBridge
  extract->>db: uploaded → extracting (conditional)
  extract->>bedrock: ApplyGuardrail on the image
  extract->>bedrock: Converse with forced tool use
  extract->>bedrock: ApplyGuardrail on the text (mask personal data)
  extract->>db: extracting → needs_review (conditional)
  Note over user,db: about 6 s from pressing Upload to "Needs your review"
  user->>web: review, correct, confirm
  web->>api: confirmDocument
  api->>db: needs_review → confirmed (conditional)
  db-)events: stream record
  events->>db: reminder, key derived from the receipt
  Note over user,events: the reminder is stored 2.4–4 s after confirming
```

Times were measured against the deployed stack in ap-southeast-1, with a browser upload and the
smoke scripts. The details are in [ADR 0005](docs/adr/0005-reminders-from-domain-events.md) and
[ADR 0006](docs/adr/0006-browser-uploads-and-guardrail.md).

## Where to look

| To see | Read |
|---|---|
| The domain model: lifecycle union, `Result`, reminder rule, events | [`document.ts`](packages/domain/src/document.ts), [`result.ts`](packages/domain/src/result.ts), [`reminder.ts`](packages/domain/src/reminder.ts), [`events.ts`](packages/domain/src/events.ts) in `packages/domain/src` |
| Table keys and the access patterns they serve | [`docs/data-model.md`](docs/data-model.md) |
| A conditional write in an AppSync JS resolver | [`Mutation.confirmDocument.ts`](packages/infra/src/resolvers/Mutation.confirmDocument.ts) |
| Extraction: state machine, retries, duplicate events | [`process.ts`](packages/functions/src/extract/process.ts) |
| Calling the model and parsing its output | [`bedrock.ts`](packages/functions/src/extract/bedrock.ts) |
| The Guardrail around extraction | [`guardrail.ts`](packages/functions/src/extract/guardrail.ts) (Lambda), [`guardrail.ts`](packages/infra/src/guardrail.ts) (CDK) |
| Streams → EventBridge relay with partial batch failures | [`relay.ts`](packages/functions/src/relay/relay.ts) |
| Least-privilege IAM, asserted on the synthesised template | [`stack.test.ts`](packages/infra/test/stack.test.ts) |
| Server Components, Server Actions, the client/server split | [`page.tsx`](apps/web/src/app/page.tsx), [`ReviewForm.tsx`](apps/web/src/components/ReviewForm.tsx), [`UploadForm.tsx`](apps/web/src/components/UploadForm.tsx) |
| Browser tests: keyboard paths and axe | [`a11y.spec.ts`](apps/web/e2e/a11y.spec.ts) |
| Checks against the deployed stack | [`packages/infra/scripts/`](packages/infra/scripts/) |
| Extraction quality, measured | [`eval/RESULTS.md`](packages/functions/eval/RESULTS.md) |

## Repository layout

```
apps/web            Next.js 16 App Router + Tailwind v4, Playwright browser tests
packages/domain     Pure TypeScript: zod schemas, document lifecycle, reminder rule, events, eval scoring
packages/functions  Lambda handlers (upload signing, extraction, stream relay, reminders) and the extraction eval
packages/infra      AWS CDK app: DynamoDB, AppSync + JS resolvers, S3, EventBridge, Guardrail, IAM; smoke scripts
docs/data-model.md  Access patterns and key design for the DynamoDB table
docs/adr            Architecture Decision Records
```

## Design notes

- **Errors are values.** Every boundary returns `Result<T, E>` where `E` is a discriminated union
  (`packages/domain/src/result.ts`). The UI switches on `error.kind` and the compiler checks that
  every case is handled.
- **Impossible states are unrepresentable.** A receipt's lifecycle
  (`uploaded → extracting → needs_review → confirmed | failed`) is a discriminated union, so a
  confirmed document without data cannot be built (`packages/domain/src/document.ts`).
- **API responses are parsed, not cast.** The AppSync adapter converts each GraphQL document to
  the domain shape with zod and validates it with the domain's own schema before the UI sees it.
- **Model output is untrusted input.** The model answers through a forced tool call whose input
  schema is generated from the domain's zod schema, and its arguments are parsed with that same
  schema. Every field is nullable so the model can say "not found" instead of guessing.
- **At-least-once events, exactly-once effects.** The extract Lambda may see the same upload
  several times; every write is conditional on the state it was computed from, so duplicates are
  skipped ([ADR 0004](docs/adr/0004-event-driven-extraction-with-bedrock.md)). A reminder's key is
  derived from its receipt, so redelivered or replayed `ReceiptConfirmed` events create nothing
  new ([ADR 0005](docs/adr/0005-reminders-from-domain-events.md)).
- **Uploads go straight to S3, on the server's terms.** The server picks the document id and
  signs a presigned POST that pins the key, the content type and the size; the browser resizes
  the photo and strips its metadata first
  ([ADR 0006](docs/adr/0006-browser-uploads-and-guardrail.md)).
- **Guardrails where they actually apply.** A Guardrail attached to Converse does not inspect
  tool-use arguments, which is where the receipt is. The extract Lambda calls ApplyGuardrail
  itself: once on the image before the model, once on the extracted text to mask personal data
  ([ADR 0006](docs/adr/0006-browser-uploads-and-guardrail.md)).
- **Domain events, not table changes.** A relay turns the DynamoDB stream into a versioned
  `ReceiptConfirmed` event on EventBridge; consumers never see the storage format.
- **Measured, not assumed.** An eval scores extraction field by field (precision / recall / F1)
  against synthetic receipts with known answers. It caught a date-conversion bug in the first
  prompt ([results](packages/functions/eval/RESULTS.md)).
- **The server/client boundary is deliberate.** Pages are Server Components; only the two forms
  and the list refresher ship JavaScript. Validation is authoritative on the server (Server
  Action), not in the browser.
- **Accessibility is tested, not promised.** Playwright drives the main flow with the keyboard
  only (skip link, review, a rejected field, confirm) and runs axe against WCAG 2.2 A/AA on every
  state, in light and dark mode. Errors are announced (`role="alert"`) and linked to their field
  (`aria-describedby`); status is text, not colour alone. axe covers what a machine can check, so
  the keyboard paths and announcements are asserted separately
  ([`apps/web/e2e`](apps/web/e2e/a11y.spec.ts)).
- **The domain package has no I/O.** An ESLint rule blocks framework and AWS SDK imports there.
- **Keys come from access patterns.** The table design starts from the list of queries in
  [docs/data-model.md](docs/data-model.md); lifecycle rules are enforced again at write time with
  DynamoDB condition expressions, so concurrent requests cannot break them
  ([ADR 0002](docs/adr/0002-single-table-dynamodb.md)).
- **The API knows who is asking.** AppSync verifies the user's Cognito token and the resolvers take
  the user id from it. No field accepts a user id, and the web server has no credentials of its own
  ([ADR 0008](docs/adr/0008-sign-in-with-cognito.md)).
- **Least privilege by default.** Each role is limited
  to the actions its code uses, and the stack tests assert the exact lists
  ([ADR 0003](docs/adr/0003-appsync-js-resolvers-and-iam-auth.md)).

## Decisions

| ADR | Decision |
|---|---|
| [0001](docs/adr/0001-monorepo-and-pure-domain-package.md) | Monorepo with a pure domain package shared by every deployable |
| [0002](docs/adr/0002-single-table-dynamodb.md) | One DynamoDB table, keys designed from access patterns |
| [0003](docs/adr/0003-appsync-js-resolvers-and-iam-auth.md) | AppSync with JavaScript resolvers, IAM authorization |
| [0004](docs/adr/0004-event-driven-extraction-with-bedrock.md) | Event-driven receipt extraction with Bedrock |
| [0005](docs/adr/0005-reminders-from-domain-events.md) | Reminders from domain events (DynamoDB Streams → EventBridge) |
| [0006](docs/adr/0006-browser-uploads-and-guardrail.md) | Browser uploads with presigned POST, and a Bedrock Guardrail around extraction |
| [0007](docs/adr/0007-working-with-ai-coding-tools.md) | Working with AI coding tools: where they helped, where they misled, and the rules that came out of it |
| [0008](docs/adr/0008-sign-in-with-cognito.md) | Sign-in with Cognito; the API takes the user id from the token |

## Known limits

These are deliberate scope cuts for a portfolio slice:

- **Accounts are by invitation.** There is no self-registration, and signing out leaves an access
  token that was already issued valid for up to an hour
  ([ADR 0008](docs/adr/0008-sign-in-with-cognito.md)).
- **The eval is small.** Six clean, synthetic receipts make a regression check for the prompt and
  schema, not a measure of accuracy on real photos. The review step exists because the model will
  be wrong sometimes.
- **The Guardrail's image filters are in preview** in ap-southeast-1 and cover four categories.
  Thai phone numbers and national ID numbers need custom regexes. ADR 0006 lists what the
  Guardrail does not do.
- **One region, one environment, no alarms.** There is no staging stack, and nothing alerts when
  a message lands in a dead-letter queue. After each deploy I checked the queues by hand.

## Getting started

Requires Node 24 and pnpm (via Corepack). No AWS account is needed for this part: the web app
uses in-memory sample data.

```bash
corepack enable pnpm
pnpm install
pnpm dev            # http://localhost:3000, in-memory sample data
pnpm check          # lint + typecheck + tests with coverage thresholds + cdk synth (as in CI)
pnpm e2e            # production build + Playwright: keyboard paths and axe (as in CI)
                    # first time: pnpm --filter @jodmubmib/web exec playwright install chromium
```

Uploading needs the deployed stack; with in-memory data the upload form says so.

### Deploy to your AWS account

Before you start:

- Sign in with credentials that can deploy CloudFormation stacks, for example `aws login`. Use
  an IAM user or role, not the root user.
- Enable access to Claude Haiku 4.5 on Bedrock in ap-southeast-1. Without it, uploads end up as
  `failed`.

Then deploy and check the live stack:

```bash
# once per account and region: the bucket and roles CDK deploys with
pnpm --filter @jodmubmib/infra exec cdk bootstrap

# `run` is required: `pnpm deploy` is a built-in pnpm command, not this script.
# CDK lists the IAM changes and asks you to confirm them.
pnpm --filter @jodmubmib/infra run deploy

pnpm --filter @jodmubmib/infra smoke          # sign in two temporary users, exercise every access pattern, check they are kept apart
pnpm --filter @jodmubmib/infra extract-smoke  # upload test images and check extraction, duplicates, failures
pnpm --filter @jodmubmib/infra reminder-smoke # confirm a receipt, watch the reminder arrive, replay the event
pnpm --filter @jodmubmib/infra upload-smoke   # upload like the browser, test the signed policy, CORS and the Guardrail
pnpm --filter @jodmubmib/infra test:evaluate  # run the resolvers in AppSync's own runtime
pnpm --filter @jodmubmib/functions eval       # score extraction on the synthetic receipts (calls Bedrock)
```

To use the deployed API from the web app, copy the stack outputs listed in
[`.env.example`](apps/web/.env.example) into `apps/web/.env.local`, create an account for yourself,
and run `pnpm dev`. Cognito e-mails a temporary password. Every fresh deploy gets new outputs and an
empty user pool, so repeat both after one.

```bash
aws cognito-idp admin-create-user --region ap-southeast-1 --user-pool-id <UserPoolId> \
  --username you@example.com --user-attributes Name=email,Value=you@example.com Name=email_verified,Value=true
```

Sign-in and browser uploads work from `http://localhost:3000` only. To serve the web app from
another address, deploy with `-c webOrigins='["https://your.domain"]'`.

Everything is on-demand or free-tier sized; an idle deployment costs close to nothing. To remove
it:

```bash
pnpm --filter @jodmubmib/infra destroy        # asks to confirm; add --force (no `--`) in scripts
```

Destroy deletes the user pool, the table, the bucket with its objects, the queues, the Guardrail and the
function logs. It leaves the log groups of AppSync and of CDK's own helper functions: two of
those never expire. Delete them by hand if you want the account clean:

```bash
aws logs describe-log-groups --region ap-southeast-1 --log-group-name-prefix /aws/lambda/JodMubMib- --query 'logGroups[].logGroupName'
aws logs describe-log-groups --region ap-southeast-1 --log-group-name-prefix /aws/appsync/apis/ --query 'logGroups[].logGroupName'
```

`pnpm --filter @jodmubmib/infra synth` builds the CloudFormation template without AWS access.

## Quality gates

CI (`.github/workflows/ci.yml`) runs on every pull request and every push to `main`:

- ESLint: typescript-eslint strict, plus the AppSync plugin for resolver code.
- `tsc` with `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. The last one
  is off in `packages/infra` only, because `aws-cdk-lib`'s types do not support it.
- Vitest with coverage thresholds: 90% lines on the domain, functions and infra packages.
- A production build, and `cdk synth` with CDK assertion tests on the template.
- Playwright against the production build: keyboard paths, axe in light and dark mode, and the
  sign-in flow against a local stand-in for Cognito and AppSync.

Commits follow [Conventional Commits](https://www.conventionalcommits.org/).

## How it was built

| Step | Scope | State |
|---|---|---|
| 1 | Monorepo, typed domain model, unit tests, CI gates, web UI on an in-memory store | ✅ done |
| 2 | Single-table DynamoDB design + AppSync GraphQL API with JS resolvers, provisioned with CDK; web app reads and confirms through AppSync | ✅ done |
| 3a | S3 upload → EventBridge → Lambda → Bedrock extraction (forced tool use, zod-validated), idempotent under duplicate events, with an eval | ✅ done |
| 3b | DynamoDB Streams → relay → EventBridge `ReceiptConfirmed` → idempotent reminder creation; web reads the stored reminder | ✅ done |
| 3c | Upload from the web app (presigned POST), Bedrock Guardrail around extraction | ✅ done |
| 4a | Accessibility checks in CI: keyboard paths and axe (WCAG 2.2 AA) in Playwright, light and dark | ✅ done |
| 4b | Architecture diagrams, README for a first-time reader | ✅ done |
| 4c | ADR: where AI coding tools helped and where they misled | ✅ done |
| 5a | Package the web app for Amplify Hosting | ✅ done |
| 5b | Sign-in with Cognito; the API takes the user from the token | 🚧 built and tested locally, not deployed yet |

Steps 1 to 4 were each deployed and checked against the live stack before the next one started.
On 2026-12-14 the stack was destroyed and deployed again by following this README alone; what
that run found is in [ADR 0007](docs/adr/0007-working-with-ai-coding-tools.md).

## Background

JodMubMib reads Thai receipts sent through LINE, extracts structured data with a vision model,
and keeps a maintenance history with mileage-based reminders. It started as my master's thesis,
which compares extraction providers on precision / recall / F1. The scoring code in
`packages/domain/src/scoring.ts` is ported from that evaluation.

## Working with AI tools

I use Claude Code for much of the implementation. Each change is small enough to review line by
line, tests are written to pin behaviour rather than to raise coverage, and CI is the gate.
[ADR 0007](docs/adr/0007-working-with-ai-coding-tools.md) lists the seventeen places where the
tool's output was wrong, what caught each one, and the working rules that came out of it.
