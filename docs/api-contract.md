# FMail API contract

## Contract version

Version `1.0.0`. RPC and HTTP must use the same normalized request and result types. Transport-specific parsing belongs at the boundary; domain policy belongs in the application service.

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
- HTTP: `kind = "http"`, `identityHmac = HMAC(Cloudflare Access subject)`.

## RPC interface

```ts
export class FmailEntrypoint extends WorkerEntrypoint<Env> {
  async sendEmail(request: SendEmailRequest): Promise<SendEmailResult>;
}
```

The caller declares a Service Binding to the entrypoint. No public route is required. Cloudflare RPC serializes plain objects and byte arrays; attachments are bounded before the call.

RPC callers must be explicitly allowlisted by deployment configuration. A Service Binding alone is not the authorization model.

## HTTP interface

```http
POST /send
Content-Type: multipart/form-data; boundary=...
Cf-Access-Jwt-Assertion: <valid Cloudflare Access JWT>
```

The endpoint is disabled by default. When `HTTP_API_ENABLED` is not exactly `true`, the route must fail closed with `404` or `503` and no send attempt.

### Multipart fields

| Part              | Type | Required | Rules                                                                  |
| ----------------- | ---- | -------- | ---------------------------------------------------------------------- |
| `idempotencyKey`  | text | Yes      | 16–128 printable ASCII characters; opaque to FMail.                    |
| `from`            | text | Yes      | Valid address; must match `ALLOWED_SENDERS` and the provider identity. |
| `fromDisplayName` | text | No       | 1–128 characters; no CR/LF or control characters.                      |
| `to`              | text | Yes      | Exactly one valid address in v1.                                       |
| `subject`         | text | Yes      | 1–255 characters; no CR/LF or control characters.                      |
| `content`         | text | Yes      | Plain text or HTML according to `contentType`.                         |
| `contentType`     | text | Yes      | `text/plain` or `text/html`.                                           |
| `attachment`      | file | No       | Binary part; filename and MIME type are required.                      |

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
| `400`       | Malformed multipart or missing required field.                                    |
| `401`       | Missing or invalid Cloudflare Access JWT.                                         |
| `403`       | Authenticated but sender, recipient, or caller is not allowed.                    |
| `405`       | HTTP method other than `POST`.                                                    |
| `409`       | Idempotency key reused with a different request hash.                             |
| `413`       | Total decoded payload or attachment exceeds 20 MB.                                |
| `422`       | Semantic validation failure, suppression lookup `ERROR`, or suppressed recipient. |
| `429`       | Monthly quota exhausted or request rate limited.                                  |
| `500`       | Internal failure.                                                                 |
| `503`       | Provider unavailable, ambiguous provider result, or no active provider.           |

Error body:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Safe, stable message",
    "requestId": "req_..."
  }
}
```

Messages must not echo addresses, message content, provider responses, stack traces, or secrets.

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
- Must be present in `ALLOWED_RECIPIENTS` when that staging safety allowlist is configured.
- Domain must resolve to at least one MX record before sending.
- Must not be present in a known provider suppression list.
- Suppression lookup failure is terminal `ERROR`.

### Subject and content

- Subject must be non-empty and at most 255 characters.
- `content` must be non-empty.
- `contentType` selects exactly one body representation.
- HTML is passed through as untrusted content; FMail must not template, evaluate, or rewrite it.
- Both values are excluded from D1 and logs.

### Attachment

- At most one attachment.
- Decoded binary content only; remote URLs are not accepted.
- Filename is sanitized and bounded.
- MIME type must be supported by both active providers.
- Total decoded message and attachment must be at most 20 MB.
- Encoded size must be checked again per provider before sending.

## Validation order

1. Transport authentication and multipart shape.
2. Required fields and types.
3. Idempotency key format.
4. Sender syntax and allowlist.
5. Recipient syntax and recipient count.
6. Subject and content checks.
7. Attachment metadata and size.
8. MX lookup.
9. Suppression lookup.
10. Canonical request hash.
11. Idempotency lookup.
12. Provider selection and quota reservation.
13. Provider invocation.

A failure before step 12 does not call a provider. A suppression lookup failure creates or updates a terminal `ERROR` record and does not call a provider.

## Idempotency

- The key is required for RPC and HTTP.
- The canonical request hash includes sender, recipient, display name, subject, content, content type, attachment filename, attachment MIME type, and attachment digest.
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

- HTTP requires a validated Cloudflare Access JWT; do not trust the presence of a header alone.
- RPC requires a Service Binding and an explicit caller allowlist.
- Never accept a provider name, broker, source kind, or caller identity from the request body.
- Never log request bodies, addresses, subjects, attachments, tokens, or raw provider responses.
- Never store plaintext addresses or message content in D1.
- Reject CR/LF injection, path traversal, malformed MIME, and unsupported media types.

## Compatibility

Additive fields may be introduced in a backward-compatible way. Removing or changing a field requires a contract version change and coordinated caller migration. The HTTP OpenAPI document in [`../openapi.yaml`](../openapi.yaml) is the machine-readable form of this contract.
