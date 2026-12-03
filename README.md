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
| 2 | Single-table DynamoDB design + AppSync GraphQL API with JS resolvers, provisioned with CDK | planned |
| 3 | S3 upload → Bedrock extraction (structured output, guardrails) → DynamoDB Streams / EventBridge → idempotent reminder creation | planned |
| 4 | Accessibility pass (axe in Playwright E2E), architecture diagram, remaining ADRs | planned |

## Architecture (target)

```
Next.js (App Router)
  ├─ Server Components ── read via AppSync (GraphQL) ──► DynamoDB (single table)
  └─ Client Component (review form) ─► Server Action ─► AppSync mutation
                                                          │
S3 upload ─► Lambda: extract ─► Bedrock (tool-use JSON) ──┘ writes "needs_review"
DynamoDB Stream (status → confirmed) ─► EventBridge ─► Lambda: create reminder (idempotent)
```

Today (step 1) the web app talks to an in-memory `DocumentStore`
([`apps/web/src/lib/document-store.ts`](apps/web/src/lib/document-store.ts)); step 2 replaces it
with an AppSync adapter behind the same interface.

## Repository layout

```
apps/web          Next.js 16 App Router + Tailwind v4
packages/domain   Pure TypeScript: zod schemas, document lifecycle, reminder rule, eval scoring
docs/adr          Architecture Decision Records
```

### Design notes

- **Errors are values.** Every boundary returns `Result<T, E>` where `E` is a discriminated union
  (`packages/domain/src/result.ts`). The UI switches on `error.kind` and the compiler checks that
  every case is handled.
- **Impossible states are unrepresentable.** A receipt's lifecycle
  (`uploaded → extracting → needs_review → confirmed | failed`) is a discriminated union, so a
  confirmed document without data cannot be built (`packages/domain/src/document.ts`).
- **Model output is untrusted input.** Extraction results are parsed with zod (`parseReceipt`);
  every field is nullable so the model can say "not found" instead of guessing.
- **The server/client boundary is deliberate.** Pages are Server Components; only the review form
  ships JavaScript. Validation is authoritative on the server (Server Action), not in the browser.
- **The domain package has no I/O.** An ESLint rule blocks framework and AWS SDK imports there.

## Getting started

Requires Node 24 and pnpm (via Corepack).

```bash
corepack enable pnpm
pnpm install
pnpm dev            # http://localhost:3000
pnpm check          # lint + typecheck + tests with coverage thresholds (same as CI)
```

## Quality gates

CI (`.github/workflows/ci.yml`) runs on every pull request: ESLint (typescript-eslint strict),
`tsc` with `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`, Vitest with a
coverage threshold on the domain package (90% lines), and a production build.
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
