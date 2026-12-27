# ADR 0003: AppSync with JavaScript resolvers, IAM authorization

- Status: accepted; the authorization part is replaced by [ADR 0008](0008-sign-in-with-cognito.md)
- Date: 2026-12-07

## Context

The web app needs to list receipts, open one, and confirm a reviewed receipt. Each operation is
a single DynamoDB call. The API must not be callable anonymously, and it must not let one user
read another user's data.

## Decision

### Resolvers: APPSYNC_JS unit resolvers, straight to DynamoDB

- Each root field has one unit resolver (`packages/infra/src/resolvers/<Type>.<field>.ts`),
  written in TypeScript and bundled with esbuild at synth time.
- Mapping between DynamoDB items and GraphQL types lives in `mapping.ts`. It is plain functions,
  unit tested in Node, and inlined into each resolver bundle.
- The receipt lifecycle is a GraphQL interface with one type per state, so a client cannot read
  `data` from a receipt that has not been confirmed. The resolver sets `__typename` from the
  item's `status`.
- `@aws-appsync/eslint-plugin` lints resolver code for features the runtime does not support
  (try/catch, regex, classes, while loops).
- The resolvers are also tested in the real APPSYNC_JS runtime through the `EvaluateCode` API
  (`test/evaluate`). This needs AWS credentials, so it runs locally rather than in CI.

### Authorization: AWS_IAM only

- No API keys. Callers sign requests with SigV4.
- The API is a backend for the web app's server, not a public API. Browsers never call it. The
  web server owns the user session and passes the caller's `userId`, and every key the resolvers
  build starts with that user id (ADR 0002).
- The DynamoDB data source role is granted exactly the actions the resolvers use (`GetItem`,
  `Query`, `UpdateItem`). The CDK L2 helper grants full read/write including `Scan` and
  `DeleteItem`, so the data source is declared with L1 constructs instead.

## Consequences

- No Lambda cold starts or Lambda cost on the read and confirm path. There is also less code:
  each resolver is about 20 lines.
- The APPSYNC_JS runtime is a restricted subset of JavaScript and cannot import npm packages at
  runtime. The domain package's zod schemas cannot run there, so the resolver repeats a few
  checks (`confirmInputProblem`). The web app validates with the domain package first, and the
  GraphQL input type makes `serviceDate` and `mileage` required.
- `@aws-appsync/utils` ships types only, so resolver handlers cannot be unit tested in Node. The
  `EvaluateCode` tests cover them. Those tests caught a real bug before the first deploy: passing
  a plain object to the DynamoDB update helper generated nested paths
  (`SET data.mileage = …`), which fail on an item that does not have `data` yet. The fix was
  `operations.replace()`.
- Trusting a `userId` argument is only safe while the web server is the only principal allowed
  to call the API. When end-user auth is added (Cognito), the resolvers will read
  `ctx.identity.sub` and the argument will be removed.

## Alternatives considered

- **Lambda resolvers.** They allow full Node.js and could reuse the domain package's zod schemas
  directly. Rejected for these operations because each is one DynamoDB call, and a Lambda adds
  cold starts, cost and a deployment artifact for no gain. Lambda stays the right tool for
  step 3 (Bedrock extraction), which is multi-step and slow.
- **VTL resolvers.** The older AppSync template language. It is harder to test and has no
  TypeScript types.
- **API key auth.** Simplest to start with, but it is a shared secret that grants access to
  every user's data if it leaks.
- **Cognito user pools now.** The right end state, but it needs a sign-in flow in the web app.
  Deferred so that this step stays about the data layer.
