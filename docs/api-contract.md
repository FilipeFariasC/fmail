# FMail API contract

## Contract version

Version `1.2.0`. RPC and HTTP must use the same normalized request and result types. Transport-specific parsing belongs at the boundary; domain policy belongs in the application service. Version `1.1.0` added the optional template body source as a backward-compatible, additive change; existing `content` requests are unchanged. Version `1.2.0` changes HTTP error responses to RFC 9457 Problem Details; request fields, RPC results, and error codes are unchanged.

## Shared types

```ts
type ContentType = "text/plain" | "text/html";
type SendStatus = "PENDING" | "SENT" | "FAILED" | "UNKNOWN" | "ERROR";
type Broker = "aws-ses" | "cloudflare-email";
type SourceKind = "internal" | "http";

interface EmailAttachment {
  filename: string;
  contentType: string;
  content: ArrayBuffer | Uint8Array;
}

interface SendEmailRequest {
  idempotencyKey: string;
  from: string;
  fromDisplayName?: string;
  to: string;
  subject: string;
  content: string;
  contentType: ContentType;
  attachment?: EmailAttachment;
}

// Alternative body source. templateData is always required with template,
// even when the template contains no placeholders.
interface TemplateSendEmailRequest {
  idempotencyKey: string;
  from: string;
  fromDisplayName?: string;
  to: string;
  subject: string;
  template: string;
  templateData: Record<string, string>;
  contentType: ContentType;
  attachment?: EmailAttachment;
}

type SendEmailInput = SendEmailRequest | TemplateSendEmailRequest;

interface SendEmailResult {
  sendId: string | null;
  status: SendStatus;
  broker: Broker | null;
  providerMessageId?: string;
  errorCode?: FmailErrorCode;
  requestId: string;
  duplicate: boolean;
}

type FmailErrorCode =
  | "VALIDATION_ERROR"
  | "TEMPLATE_VALIDATION_ERROR"
  | "SENDER_NOT_ALLOWED"
  | "RECIPIENT_NOT_ALLOWED"
  | "RECIPIENT_SYNTAX"
  | "MX_LOOKUP_FAILED"
  | "SUPPRESSION_LOOKUP_ERROR"
  | "SUPPRESSED_RECIPIENT"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "QUOTA_EXHAUSTED"
  | "PROVIDER_REJECTED"
  | "PROVIDER_UNAVAILABLE"
  | "IDEMPOTENCY_CONFLICT"
  | "ACCESS_UNAUTHORIZED"
  | "NOT_FOUND"
  | "METHOD_NOT_ALLOWED"
  | "CONFIGURATION_ERROR"
  | "INTERNAL_ERROR";
```

The internal source is never accepted from the request body. The entrypoint sets it:

```ts
interface RequestSource {
  kind: SourceKind;
  identityHmac: string | null;
}
```

- RPC: `kind = "internal"`, `identityHmac = null`.
- HTTP: `kind = "http"`, `identityHmac = HMAC(Cloudflare Access subject)`. The local-only dev bypass uses a fixed `local-development` subject.

## RPC interface

```ts
export class FmailWorker extends WorkerEntrypoint<Env> {
  // Runtime input is validated; callers use the SendEmailInput type.
  async sendEmail(input: unknown): Promise<SendEmailResult>;
}
```

The caller declares a Service Binding to the entrypoint. No public route is required. Cloudflare RPC serializes plain objects and byte arrays; attachments are bounded before the call.

The complete RPC contract, including Cloudflare's schema-less Workers RPC
model, Service Binding configuration, TypeScript type generation, and caller
examples, is in [`rpc-contract.md`](rpc-contract.md).

RPC callers must be explicitly allowlisted by deployment configuration. A Service Binding alone is not the authorization model.

## HTTP interface

```http
POST /send
Content-Type: multipart/form-data; boundary=...
Cf-Access-Jwt-Assertion: <valid Cloudflare Access JWT>
```

The endpoint is disabled by default in every deployed profile. Enable it per environment with `HTTP_API_ENABLED=true`; when enabled, every cloud request still requires a valid Access JWT. When `HTTP_API_ENABLED` is not exactly `true`, the route must fail closed with `404` or `503` and no send attempt. A missing or invalid JWT returns `401 ACCESS_UNAUTHORIZED`.

Local development is the only exception: `mise run dev-staging` sets `ENVIRONMENT=local`, `HTTP_API_ENABLED=true`, and `LOCAL_HTTP_AUTH_BYPASS=true`. Configuration rejects that bypass outside `ENVIRONMENT=local`, so deployed staging and production always validate Access.

### Multipart fields

| Part              | Type | Required    | Rules                                                                  |
| ----------------- | ---- | ----------- | ---------------------------------------------------------------------- |
| `idempotencyKey`  | text | Yes         | 16–128 printable ASCII characters; opaque to FMail.                    |
| `from`            | text | Yes         | Valid address; must match `ALLOWED_SENDERS` and the provider identity. |
| `fromDisplayName` | text | No          | 1–128 characters; no CR/LF or control characters.                      |
| `to`              | text | Yes         | Exactly one valid address in v1.                                       |
| `subject`         | text | Yes         | 1–255 characters; no CR/LF or control characters.                      |
| `content`         | text | Conditional | Direct body; exactly one body source is required.                      |
| `template`        | text | Conditional | Literal template with `{{key}}` placeholders; requires `templateData`. |
| `templateData`    | text | Conditional | JSON object with flat string values; required with `template`.         |
| `contentType`     | text | Yes         | `text/plain` or `text/html`.                                           |
| `attachment`      | file | No          | Binary part; filename and MIME type are required.                      |

Exactly one body source is required: either `content`, or `template` together
with `templateData`. Sending neither, both, `template` without `templateData`,
or `templateData` without `template` returns `400 TEMPLATE_VALIDATION_ERROR`.
`templateData` must be a text part containing a JSON object; uploading it as a
file is rejected. It is required even when the template has no placeholders;
send `{}` in that case. Unreferenced properties are allowed. Values must be
strings; numbers, booleans, `null`, arrays, and nested objects are rejected.

Template placeholders are exactly `{{key}}` with keys matching
`[A-Za-z_][A-Za-z0-9_]*`. Missing variables, nested paths, directives, and
malformed or unclosed placeholders are rejected before hashing or sending, and
the rendered body must be non-empty. Rendering is deterministic and runs before
idempotency hashing, so providers receive the existing normalized
`content`/`contentType` representation.

Templates are capped at 10,000 placeholders. Raw template input, the rendered
body, and the aggregate message are each bounded by the 20 MB limit. Exceeding
any bound returns `413 PAYLOAD_TOO_LARGE` without a provider call.

Exactly one `attachment` part is allowed. The filename must not contain path separators or control characters. The decoded total request size, including the attachment, must not exceed 20 MB. The attachment itself must not exceed 20 MB.

### HTTP response

```json
{
  "sendId": "01J...",
  "status": "SENT",
  "broker": "aws-ses",
  "providerMessageId": "provider-id",
  "requestId": "req_...",
  "duplicate": false
}
```

| HTTP status | Condition                                                                         |
| ----------- | --------------------------------------------------------------------------------- |
| `200`       | `SENT` final result.                                                              |
| `202`       | `PENDING`; identical idempotency request is still in progress.                    |
| `400`       | Malformed multipart, missing field, invalid body source, or template failure.     |
| `401`       | Missing or invalid Cloudflare Access JWT.                                         |
| `403`       | Authenticated but sender, recipient, or caller is not allowed.                    |
| `405`       | HTTP method other than `POST`.                                                    |
| `409`       | Idempotency key reused with a different request hash.                             |
| `413`       | Total decoded payload or attachment exceeds 20 MB.                                |
| `422`       | Semantic validation failure, suppression lookup `ERROR`, or suppressed recipient. |
| `429`       | Monthly quota exhausted or request rate limited.                                  |
| `500`       | Internal failure.                                                                 |
| `503`       | Provider unavailable, ambiguous provider result, or no active provider.           |

Error body (RFC 9457 Problem Details):

```json
{
  "type": "https://fmail.example/problems/VALIDATION_ERROR",
  "title": "Unprocessable Content",
  "status": 422,
  "detail": "The request is invalid.",
  "instance": "https://fmail.example/requests/req_...",
  "code": "VALIDATION_ERROR",
  "requestId": "req_..."
}
```

HTTP errors use the `application/problem+json` media type. `type`, `title`,
`status`, `detail`, and `instance` are RFC 9457 members; `code` and `requestId`
are extension members retained from the previous error contract. The
`fmail.example` domain is reserved for documentation and is an opaque,
non-dereferenceable identifier — not a hosted service. `title` is derived from
the HTTP status phrase and is stable across occurrences; `detail` is the safe
message for the code. Clients that parsed the former nested `error` object must
migrate to the top-level members.

Messages must not echo addresses, message content, provider responses, stack traces, or secrets. Template body-source, syntax, and rendering failures return `400` with `TEMPLATE_VALIDATION_ERROR`.

The HTTP error representation changed in HTTP API version `1.2.0` from a custom nested `error` object to RFC 9457 Problem Details. RPC results and `FmailErrorCode` values did not change.

Inserted values are not re-scanned for placeholders; a value that contains `{{...}}` is inserted literally.

## Field rules

### Sender

- Must be a syntactically valid address.
- Must be normalized to lowercase domain form.
- Must be present in `ALLOWED_SENDERS`.
- Must belong to a verified identity for the selected provider.
- Display name is encoded safely; CR/LF and control characters are rejected.

### Recipient

- Exactly one recipient in v1.
- Must be syntactically valid.
- Must be present in `ALLOWED_RECIPIENTS` when that optional allowlist is configured. When empty, any valid recipient is accepted.
- Domain must resolve to at least one MX record before sending.
- Must not be present in a known provider suppression list.
- Suppression lookup failure is terminal `ERROR`.

### Subject and body

- Subject must be non-empty and at most 255 characters.
- `contentType` selects exactly one body representation.
- Direct `content` must be non-empty.
- A template body is rendered with flat, string-valued `templateData`. Every
  `{{key}}` occurrence is replaced; a referenced key absent from the data is an
  error, not an empty string.
- For `text/plain`, values are inserted literally. For `text/html`, only the
  inserted values are escaped (`&`, `<`, `>`, `"`, `'`); the template markup is
  not sanitized or rewritten.
- Escaping is not context-aware sanitization. Callers must supply a safe
  template, validate URL-valued placeholders (for example, require HTTPS for
  `{{link}}`), and must not place placeholders in script, CSS, event-handler, or
  other special contexts and assume they are safe.
- Template rendering runs before the canonical request hash. Providers receive
  only the final normalized body.
- Raw templates, template data, rendered bodies, and subjects are excluded from
  D1 and logs.

### Attachment

- At most one attachment.
- Decoded binary content only; remote URLs are not accepted.
- Filename is sanitized and bounded.
- MIME type must be supported by both active providers.
- Total decoded message and attachment must be at most 20 MB.
- Encoded size must be checked again per provider before sending.

## Validation order

RPC and HTTP share the same pre-send stages; only transport authentication and multipart parsing happen earlier for HTTP. Stages run in a fixed order:

1. Transport authentication and multipart shape (HTTP only).
2. Field parsing, body-source selection, and normalization: required fields and types, idempotency key format, sender and recipient syntax, subject, direct content or template rendering, attachment metadata and size.
3. Canonical request hash and address HMACs. The hash covers the final rendered body.
4. Sender allowlist.
5. Recipient allowlist.
6. Idempotency lookup.
7. MX lookup.
8. Suppression lookup.
9. Provider selection and quota reservation.
10. Provider invocation.

A failure before step 9 does not call a provider. The idempotency lookup runs before MX and suppression, so an existing record returns its result without new DNS or suppression calls. A suppression lookup failure creates or updates a terminal `ERROR` record and does not call a provider.

## Idempotency

- The key is required for RPC and HTTP.
- The canonical request hash includes sender, recipient, display name, subject, final body (direct or rendered), content type, attachment filename, attachment MIME type, and attachment digest.
- A template request and a direct-content request that produce the same normalized body and metadata have the same hash and are treated as duplicates.
- The same key and same hash returns the existing result with `duplicate: true`.
- The same key and different hash returns `ERROR` with `IDEMPOTENCY_CONFLICT`.
- A `PENDING` duplicate returns `PENDING`; it must not start a second provider call.
- A duplicate after `UNKNOWN` returns `UNKNOWN`; it must not fall back or resend.
- A deliberate retry after `FAILED` or `ERROR` requires a new idempotency key.

## Quota behavior

- Per-environment limit: 300 successful sends per UTC calendar month in production and 20 in staging by default.
- Only `SENT` counts as successful usage.
- `PENDING` and `UNKNOWN` hold capacity so concurrent requests cannot overshoot.
- `FAILED` and pre-send `ERROR` release the reservation.
- Active provider allocations are weighted; defaults are AWS `2`, Cloudflare `1`.
- When only one provider is active, it receives the full global allocation.
- Exhaustion returns `ERROR` with `QUOTA_EXHAUSTED` and no provider call.

## Security requirements

- Deployed HTTP requires a validated Cloudflare Access JWT; do not trust the presence of a header alone. The local dev bypass is explicit, environment-gated, and never available in staging or production.
- RPC requires a Service Binding and an explicit caller allowlist.
- Never accept a provider name, broker, source kind, or caller identity from the request body.
- Never log request bodies, templates, template data, rendered output, addresses, subjects, attachments, tokens, or raw provider responses.
- Never store plaintext addresses or message content in D1.
- Reject CR/LF injection, path traversal, malformed MIME, and unsupported media types.
- Template rendering performs own-property string lookup only. It does not merge
  context objects, resolve prototype or nested paths, evaluate expressions, load
  code or modules, or perform filesystem or network access.

## Compatibility

Additive fields may be introduced in a backward-compatible way. Removing or changing a field requires a contract version change and coordinated caller migration. The RPC interface is defined by TypeScript types in [`rpc-contract.md`](rpc-contract.md); the HTTP OpenAPI document in [`../openapi.yaml`](../openapi.yaml) is the machine-readable form of the HTTP transport.
