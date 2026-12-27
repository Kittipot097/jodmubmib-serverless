# ADR 0008: Sign-in with Cognito, and the user id from the token

- Status: accepted
- Date: 2026-12-27
- Replaces the authorization part of [ADR 0003](0003-appsync-js-resolvers-and-iam-auth.md)

## Context

Until now every request acted as one demo user. The API accepted IAM-signed requests and took a
`userId` argument, which was safe only while the web server was its one caller and passed the
right id. Two things made that worth changing before the app goes online with real data:

- Anyone who could open the site would see, confirm and upload the same receipts.
- Every upload costs a model call, so an open upload form is an open bill.

ADR 0003 already named the end state: Cognito, `ctx.identity.sub`, and no `userId` argument.

## Decision

### The API trusts the token, not the caller

- AppSync's only authorization mode is the Cognito user pool. It verifies the token before any
  resolver runs.
- No field takes a `userId`. Resolvers build keys from `ctx.identity.sub` (`callerId`), and the
  upload function reads `identity.sub` from the event AppSync sends it.
- The web server forwards the signed-in user's access token. It needs no AWS credentials, so a
  bug in it can expose at most the users who are signed in, not the whole table.
- In the web app a `DocumentStore` belongs to one user. Its methods have no user id to get wrong.

### Accounts by invitation

Self-registration is off. An administrator creates each account, which is what keeps strangers
from uploading.

### The server runs the sign-in, the browser holds no readable token

- Authorization code flow with PKCE on Cognito's own pages. The app never sees a password.
- A public client: PKCE protects the code, and there is no client secret to store or rotate.
- Tokens live in `HttpOnly`, `SameSite=Lax` cookies, with the `__Host-` prefix on HTTPS.
- `proxy.ts` renews the access token (1 hour) with the refresh token (30 days), because Server
  Components cannot set cookies. It is not the access check: every page and action calls
  `requireUser`, and AppSync checks again.
- The app reads the user id from the token without checking the signature. Only AppSync's check
  protects data; a forged cookie gets an error instead of receipts.

### Sample data stays open

Without `APPSYNC_URL` the app runs on sample data and has no sign-in. With it, a missing Cognito
setting makes every request fail; the app never falls back to being open.

## Consequences

- Receipts stored for `user_demo` belong to nobody who can sign in.
- The smoke scripts need real users. They create temporary ones through the admin API, sign them
  in with a second client that has only the admin password flow, and delete them afterwards.
- Signing out revokes the refresh token and ends the session at Cognito, but an access token that
  was already issued stays valid at AppSync until it expires, up to an hour later.
- Every address of the web app must be in the stack's `webOrigins`, which now also sets the
  sign-in callback and sign-out addresses.
- The browser tests run against a local stand-in for Cognito and AppSync (`e2e/stub-aws.mjs`).
  It checks the app's side of the protocol. That the real services agree is for the smoke
  scripts and a manual sign-in after deploying.

## Alternatives considered

- **Keep IAM and check the session in the web server only.** Fewer changes, but one wrong
  `userId` in the web app would show a stranger's receipts, and hosting would need a role that
  can call the API for everyone.
- **Amplify's client library.** It keeps tokens where page scripts can read them by default, and
  the app needs a small part of what it does.
- **A confidential client with a secret.** Slightly stronger if a refresh token leaks, at the
  price of a secret in every environment.
- **API access from the browser.** Would need readable tokens and give up the server-side
  validation in front of the API.
