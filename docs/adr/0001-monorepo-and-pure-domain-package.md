# ADR 0001: Monorepo with a pure domain package

- Status: accepted
- Date: 2026-12-03

## Context

The system will have a Next.js app, Lambda functions and CDK infrastructure code, all in
TypeScript. The same rules apply everywhere: what a valid receipt is, which lifecycle transitions
are allowed, and how a reminder is derived. If each deployable keeps its own copy of these rules,
the copies will drift apart. A Lambda could accept a receipt that the UI rejects.

## Decision

- Use a pnpm workspace with Turborepo: `apps/*` for deployables, `packages/*` for shared code.
- Put all business rules in `packages/domain`. It has no I/O and no framework or AWS SDK imports,
  and ESLint enforces this (`no-restricted-imports` in `packages/domain/eslint.config.js`).
- The domain package is consumed as TypeScript source (`"exports": "./src/index.ts"`, Next.js
  `transpilePackages`). No build step is needed until a Lambda bundle requires one, and esbuild
  in CDK can bundle source directly.
- Failures cross boundaries as `Result<T, E>` with a discriminated-union `E`, never as thrown
  exceptions.

## Consequences

- One `pnpm check` gates the whole system, and Turborepo caches unchanged packages.
- Domain tests are fast and need no mocks, so a high coverage threshold (90% lines) is cheap to
  hold there. Adapter code (DynamoDB, AppSync, Bedrock) is tested with integration tests instead.
- Moving a rule into the domain package costs a small amount of extra structure. For a codebase
  this size, that is accepted.

## Alternatives considered

- **Separate repos per deployable.** Rejected: shared types would need publishing and versioning
  before any real reuse exists.
- **Nx.** More capable, but heavier than needed for two to four packages. Turborepo plus pnpm
  workspaces covers task caching and ordering.
