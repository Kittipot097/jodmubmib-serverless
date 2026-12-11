# JodMubMib Serverless

Photograph a car-repair receipt, let AI read it, confirm the result, and get a reminder when
your next service is due.

This repo is a serverless rebuild of one slice of [JodMubMib](#background), a LINE bot + web app I
built on Next.js and Supabase. Here the same product slice is being rebuilt on AWS
(CDK, AppSync, DynamoDB, Lambda, Bedrock), one small vertical step at a time, with the design
decisions written down as ADRs.

## Status

| Step | Scope | State |
|---|---|---|
| 1 | Monorepo, typed domain model, unit tests, CI gates, web UI on an in-memory store | ✅ done |
| 2 | Single-table DynamoDB design + AppSync GraphQL API with JS resolvers, provisioned with CDK; web app reads and confirms through AppSync | ✅ done |
| 3a | S3 upload → EventBridge → Lambda → Bedrock extraction (forced tool use, zod-validated), idempotent under duplicate events, with an eval | ✅ done |
| 3b | DynamoDB Streams → relay → EventBridge `ReceiptConfirmed` → idempotent reminder creation; web reads the stored reminder | ✅ done |
| 3c | Upload from the web app (presigned POST), Bedrock Guardrail around extraction | ✅ done |
| 4a | Accessibility checks in CI: keyboard paths and axe (WCAG 2.2 AA) in Playwright, light and dark | ✅ done |
| 4b | Architecture diagram, README for a first-time reader | planned |
| 4c | ADR: where AI coding tools helped and where they misled | planned |

## Architecture (target)

```
Next.js (App Router)
  ├─ Server Components ── read via AppSync (GraphQL) ──► DynamoDB (single table)
  ├─ Client Component (review form) ─► Server Action ─► AppSync mutation
  └─ Client Component (upload) ─► Server Action ─► AppSync createUpload ─► Lambda: sign presigned POST
       └─► browser POSTs the photo straight to S3
                                                                              │
S3 ─► EventBridge ─► Lambda: extract ─► Guardrail ─► Bedrock ─► Guardrail ────┘ writes "needs_review"
DynamoDB Stream (confirmed only) ─► relay ─► EventBridge: ReceiptConfirmed ─► Lambda: reminder (idempotent)
```

The web app depends on a `DocumentStore` port
([`apps/web/src/lib/document-store.ts`](apps/web/src/lib/document-store.ts)) with two adapters:
AppSync ([`appsync-store.ts`](apps/web/src/lib/appsync-store.ts), requests signed with SigV4) and
in-memory sample data. Setting `APPSYNC_URL` selects AppSync. Both adapters enforce the same
rule: a confirmation is saved only if the receipt is still waiting for review.

## Repository layout

```
apps/web          Next.js 16 App Router + Tailwind v4
packages/domain   Pure TypeScript: zod schemas, document lifecycle, reminder rule, eval scoring
packages/functions  Lambda handlers (upload signing, extraction, stream relay, reminders) and the extraction eval
packages/infra    AWS CDK app: DynamoDB table, AppSync API, APPSYNC_JS resolvers, extraction and reminder pipelines
docs/data-model.md  Access patterns and key design for the DynamoDB table
docs/adr          Architecture Decision Records
```

### Design notes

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
- **Least privilege by default.** The API accepts only IAM-signed requests, and its DynamoDB role
  can call exactly the operations the resolvers use
  ([ADR 0003](docs/adr/0003-appsync-js-resolvers-and-iam-auth.md)).

## Getting started

Requires Node 24 and pnpm (via Corepack).

```bash
corepack enable pnpm
pnpm install
pnpm dev            # http://localhost:3000, in-memory sample data
pnpm check          # lint + typecheck + tests with coverage thresholds + cdk synth (as in CI)
pnpm e2e            # production build + Playwright: keyboard paths and axe (as in CI)
                    # first time: pnpm --filter @jodmubmib/web exec playwright install chromium
```

To run the web app against the deployed API, put the stack's `GraphqlUrl` output in
`apps/web/.env.local` (see [`.env.example`](apps/web/.env.example)) and sign in with `aws login`.

### Infrastructure (`packages/infra`)

```bash
pnpm --filter @jodmubmib/infra synth          # synthesise the CloudFormation template (no AWS access)
pnpm --filter @jodmubmib/infra test:evaluate  # run resolvers in AppSync's runtime (needs AWS credentials)
pnpm --filter @jodmubmib/infra deploy         # deploy to ap-southeast-1 (after `cdk bootstrap`)
pnpm --filter @jodmubmib/infra smoke          # seed demo data and exercise every access pattern via AppSync
pnpm --filter @jodmubmib/infra extract-smoke  # upload test images and check extraction, duplicates, failures
pnpm --filter @jodmubmib/infra reminder-smoke # confirm a receipt, watch the reminder arrive, replay the event
pnpm --filter @jodmubmib/infra upload-smoke   # upload like the browser, test the signed policy, CORS and the Guardrail
pnpm --filter @jodmubmib/functions eval       # score extraction on the synthetic receipts (calls Bedrock)
pnpm --filter @jodmubmib/infra destroy        # remove everything again
```

Everything is on-demand or free-tier sized; an idle deployment costs close to nothing.

## Quality gates

CI (`.github/workflows/ci.yml`) runs on every pull request: ESLint (typescript-eslint strict, plus
the AppSync plugin for resolver code), `tsc` with `strict`, `noUncheckedIndexedAccess` and
`exactOptionalPropertyTypes` (off in `packages/infra` only, because `aws-cdk-lib`'s types do not
support it), Vitest with coverage thresholds (90% lines on the domain, functions and infra
packages), a production build, and `cdk synth` with CDK assertion tests on the template.
Commits follow [Conventional Commits](https://www.conventionalcommits.org/).

## Background

JodMubMib reads Thai receipts sent through LINE, extracts structured data with a vision model,
and keeps a maintenance history with mileage-based reminders. It started as my master's thesis,
which compares extraction providers on precision / recall / F1. The scoring code in
`packages/domain/src/scoring.ts` is ported from that evaluation.

## Working with AI tools

I use Claude Code for much of the implementation. Each change is small enough to review line by
line, tests are written to pin behaviour rather than to raise coverage, and CI is the gate.
Where an AI suggestion was rejected for a design reason, the ADR for that decision says so.
