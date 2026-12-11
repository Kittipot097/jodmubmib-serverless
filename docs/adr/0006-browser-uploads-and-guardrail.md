# ADR 0006: Browser uploads with presigned POST, and a Bedrock Guardrail around extraction

- Status: accepted
- Date: 2026-12-11

## Context

Until now receipts reached the bucket only from scripts. The web app needs an upload button.
Photos come from phones, so they are often 3–6 MB, rotated by EXIF, and carry GPS metadata.

Two rules from earlier decisions still hold:

- The S3 key carries the identity (`uploads/<userId>/<docId>.<ext>`, ADR 0004). Whoever chooses
  the key chooses which user and document an image belongs to.
- Browsers never call AppSync; the web app's server does, with IAM (ADR 0003).

The extraction also needs a safety layer: refuse harmful images before a model sees them, and
keep personal data that the model copies off a receipt out of the stored result.

## Decision

### Uploads: the server signs, the browser sends the bytes straight to S3

```
browser ─► Server Action startUpload ─► AppSync createUpload ─► Lambda: sign presigned POST
browser ─► POST image to S3 (CORS: the web origin only)
S3 ─► EventBridge ─► extract Lambda (ADR 0004) ─► document appears; the page refreshes itself
```

- **The server picks the document id**, a ULID, and therefore the key. The client sends only the
  image type. A caller cannot overwrite another document or write outside its prefix.
- **Presigned POST, not presigned PUT.** A POST policy can carry conditions that S3 enforces:
  the exact key, the content type, and `content-length-range` up to 3.75 MB (Bedrock's limit).
  A presigned PUT cannot limit the size.
- **A direct Lambda resolver for this one field.** Signing needs SigV4, and APPSYNC_JS has no
  crypto. The other fields stay JS resolvers on the table (ADR 0003). The function's role may only
  `s3:PutObject` under `uploads/`, because a presigned POST acts with the signer's permissions.
- **Image bytes never pass through the Next.js server.** Server Actions have body-size limits, and
  routing a photo through a server only to forward it to S3 adds cost and latency.
- **The browser re-encodes the photo** to JPEG at 1568 px on the long edge (`fitWithin` in
  `apps/web/src/lib/upload.ts`). Claude scales larger images down to about that size anyway, so
  nothing is lost. It also keeps phone photos well below the size limit, applies EXIF rotation,
  and drops the metadata, GPS location included.
- **Only JPEG and PNG are accepted.** These are the formats the Guardrail image filter can screen.
  WebP was accepted in step 3a; it is now ignored like any other foreign key.
- **No document is written before the image arrives.** The extract Lambda still creates it from
  the S3 event (ADR 0004), so an abandoned upload leaves nothing behind. The page shows a
  placeholder for the id it was given and refreshes every 2 seconds, for at most 90 seconds,
  while anything is pending.

### Guardrail: two ApplyGuardrail calls, not `guardrailConfig` on Converse

A Guardrail attached to a Converse call evaluates text and `guardContent` blocks. It does **not**
evaluate tool definitions, tool results or the arguments the model generates in `toolUse.input`
([AWS docs](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-use-converse-api.html)).
The receipt is exactly those arguments (forced tool use, ADR 0004), so an attached Guardrail
would check almost nothing. The extract Lambda calls the ApplyGuardrail API itself instead:

```
image ─► ApplyGuardrail INPUT (image content filters) ─► Converse ─► ApplyGuardrail OUTPUT (free text) ─► store
```

| Call | Policy | Action |
|---|---|---|
| INPUT, the image | Content filters: sexual, violence, hate, insults, at MEDIUM | Block: the document fails at once, the model is not called |
| OUTPUT, garage name + item names | E-mail, phone, card number (built-in); Thai phone and Thai national ID (regex) | Mask: the match becomes `{THAI_PHONE}` etc. in the stored data |

- **Masking, not blocking, for personal data.** A receipt with a phone number on it is still a
  valid receipt. Masking keeps the useful data and drops the personal part.
- **Thai formats use regexes.** The built-in detectors target English and other Latin-script
  formats. `THAI_PHONE` and `THAI_NATIONAL_ID` are defined in `packages/infra/src/guardrail.ts`
  and tested against sample numbers, mileage, prices and dates.
- **The mask is applied by our code from the Guardrail's findings.** Every free-text field is sent
  in one call, and each reported match is replaced in each field (`maskMatches`). Reading the
  masked output text back would mean splitting one string into fields again.
- **The Lambda pins a published version, never DRAFT.** The version's construct id contains a
  hash of the policies, so changing a policy publishes a new version in the same deploy.
- **Ordering saves money.** The image is screened before the model call, so a refused image costs
  one Guardrail call, not a model call.

### What the Guardrail does not do

- **Prompt injection in the image.** The prompt-attack filter needs tagged text input, and for
  images it is generally available only in other Regions. In ap-southeast-1 image filtering is in
  preview and covers four categories. The defence against text in the image stays where it was:
  the system prompt treats it as data, forced tool use limits the answer to the schema, and zod
  validates it. The eval keeps a receipt that tries to change the total.
- **Off-topic photos** (a cat, a menu) are not refused. The model returns nulls, which the user
  sees on the review page. A "not a receipt" check would be a schema change, measured by the eval.
- **The schema is the first line of defence.** It never asks for the customer's name, phone or
  plate. The Guardrail catches what the model copies into free-text fields anyway.

## Verified on the deployed stack

`pnpm --filter @jodmubmib/infra upload-smoke` (14 checks) and an upload through the web app:

- A 5000×3459 px, 1.5 MB photo arrived in S3 as a 1568×1085 px, 90 KB JPEG with no camera
  metadata. It was read and listed for review about 6 seconds after the upload button was pressed.
- S3 refuses a body over 3.75 MB (400), a key or content type the server did not sign (403), and
  a CORS preflight from another origin (403).
- The Guardrail reports the image as evaluated (`guardrailCoverage.images`: 1 of 1, all four
  filters scored), so the preview image filter does run in ap-southeast-1.
- The Guardrail finds `081-234-5678`, `1-2345-67890-12-3` and an e-mail address, and leaves
  `5W-30` alone. The built-in PHONE detector also flags the 13-digit national ID, so a
  Thai-specific regex label wins over a generic one when both flag the same text.
- The first browser upload sorted *last* in the list: the fixtures had ids like `doc_01`, and
  `d` sorts after every ULID character. The fixtures now have ULIDs made from their upload times.

## Consequences

- A receipt costs two Guardrail calls on top of the model call. At this volume that is a
  fraction of a US cent.
- Image screening depends on a preview feature in ap-southeast-1. If it changes, only the INPUT
  call is affected. Unit tests cover the adapter, and `upload-smoke` checks the deployed
  Guardrail.
- The bucket accepts browser POSTs from the origins in the `webOrigins` CDK context, by default
  `http://localhost:3000`. A hosted web app adds its origin there.
- The web app still acts as the demo user. Real sign-in (Cognito) would replace `DEMO_USER_ID`;
  the API's IAM-only rule and the server-chosen key would stay the same.
