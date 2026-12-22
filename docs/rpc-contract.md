# FMail RPC contract

## Purpose

The Service Binding RPC interface is the canonical FMail contract. The optional
HTTP endpoint mirrors the same request and result semantics for external
callers. This document defines:

- how Cloudflare Workers RPC is specified;
- the FMail entrypoint and its public method;
- the request and result types;
- status, error, idempotency, and quota behavior;
- the Service Binding setup and caller example;
- serialization, security, and compatibility rules.

The HTTP contract is documented in [`api-contract.md`](api-contract.md) and
[`../openapi.yaml`](../openapi.yaml). OpenAPI describes only the HTTP transport;
it does not describe the RPC interface.

## How Cloudflare specifies Workers RPC

Cloudflare Workers RPC is a JavaScript-native RPC system built on Cap'n Proto
RPC. Cloudflare does **not** require or publish a `.capnp` schema for a Worker's
public interface, and Workers RPC does not require Cap'n Proto schema files or
code generation.

The contract is expressed through ordinary TypeScript:

1. A Worker extends `WorkerEntrypoint` and exposes public methods.
2. Callers declare a Service Binding to the Worker.
3. `wrangler types` reads the callee's configuration and generates a typed
   `Service<...>` binding for the caller.
4. Arguments and return values use structured-clone-compatible values.

In other words, Cap'n Proto is the wire protocol underneath Workers RPC, not the
application-level interface definition. FMail therefore ships
[`../schema/fmail.capnp`](../schema/fmail.capnp) as a recommended, non-normative
reference schema; Workers RPC does not consume it. The TypeScript types in this
document and the entrypoint source remain the interface definition.

References:

- [Workers RPC](https://developers.cloudflare.com/workers/runtime-apis/rpc/)
- [RPC (WorkerEntrypoint)](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/)
- [Workers RPC TypeScript](https://developers.cloudflare.com/workers/runtime-apis/rpc/typescript/)
- [Workers RPC visibility and security model](https://developers.cloudflare.com/workers/runtime-apis/rpc/visibility/)

## Entrypoint

FMail exports one default `WorkerEntrypoint`:

```ts
import { WorkerEntrypoint } from "cloudflare:workers";

export default class FmailWorker extends WorkerEntrypoint<Env> {
  async sendEmail(input: unknown): Promise<SendEmailResult>;
}
```

The method accepts `unknown` because validation is authoritative inside FMail.
Callers should construct the typed `SendEmailInput` described below. The server
rejects unknown fields, malformed values, and oversized payloads rather than
trusting the caller's types.

FMail has no named entrypoints. A Service Binding must omit `entrypoint`; do not
set it to `"default"`.

## Service Binding setup

The caller declares a Service Binding in its own `wrangler.jsonc`:

```jsonc
{
  "services": [
    {
      "binding": "FMAIL",
      "service": "fmail-production",
    },
  ],
}
```

Use the service name for the target environment:

| Environment | Service name       |
| ----------- | ------------------ |
| Local       | `fmail`            |
| Staging     | `fmail-staging`    |
| Production  | `fmail-production` |

The binding name (`FMAIL` above) is chosen by the caller. Each environment must
bind to its own FMail Worker; never point a non-production caller at the
production Worker.

### TypeScript types

Generate the caller's binding types from both Wrangler configurations:

```sh
yarn exec wrangler types \
  -c ./wrangler.jsonc \
  -c ../fmail/wrangler.jsonc
```

The FMail checkout must have a local `wrangler.jsonc` created from `wrangler.jsonc.example`; the real file is gitignored. The generated environment contains a typed Service binding:

```ts
interface Env {
  FMAIL: Service<import("../fmail/src/index").default>;
}
```

A complete caller example:

```ts
// Import the shared type from FMail, or declare it locally in the caller.
import type { SendEmailRequest } from "../fmail/src/domain/types";

export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    const result = await env.FMAIL.sendEmail({
      idempotencyKey: crypto.randomUUID(),
      from: "noreply@example.com",
      to: "user@example.net",
      subject: "Hello from FMail",
      content: "<p>Hello</p>",
      contentType: "text/html",
    } satisfies SendEmailRequest);

    return Response.json(result);
  },
};
```

Because the server signature accepts `unknown`, the generated binding type does
not enforce `SendEmailRequest` at compile time. Type the request in the caller
using the interface below; runtime validation remains authoritative.

All RPC calls are asynchronous from the caller's perspective. `await` the
result even though the method performs work synchronously.

## Request

```ts
type ContentType = "text/plain" | "text/html";

interface EmailAttachment {
  filename: string;
  contentType: string;
  content: Uint8Array | ArrayBuffer;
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

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type TemplateData = Record<string, JsonValue>;

// Stored templates are admin-managed Liquid records in D1. Callers supply the
// ID and structured data; rendered content is derived inside FMail.
interface StoredTemplateSendEmailRequest {
  idempotencyKey: string;
  from: string;
  fromDisplayName?: string;
  to: string;
  subject: string;
  templateId: string;
  templateData: TemplateData;
  contentType: ContentType;
  attachment?: EmailAttachment;
}

type SendEmailInput = SendEmailRequest | TemplateSendEmailRequest | StoredTemplateSendEmailRequest;
```

| Field             | Required    | Rules                                                                |
| ----------------- | ----------- | -------------------------------------------------------------------- |
| `idempotencyKey`  | Yes         | 16–128 printable ASCII characters; opaque to FMail.                  |
| `from`            | Yes         | Valid address; must match `ALLOWED_SENDERS` and a verified identity. |
| `fromDisplayName` | No          | 1–128 characters; no CR/LF or control characters.                    |
| `to`              | Yes         | Exactly one valid address in v1.                                     |
| `subject`         | Yes         | 1–255 characters; no CR/LF or control characters.                    |
| `content`         | Conditional | Non-empty direct body; exactly one body source is required.          |
| `template`        | Conditional | Inline plain-text or HTML template with `{{key}}` placeholders.      |
| `templateId`      | Conditional | Admin-managed stored Liquid template ID; requires `templateData`.    |
| `templateData`    | Conditional | JSON object; flat strings for `template`, nested values for stored.  |
| `contentType`     | Yes         | `text/plain` or `text/html`; must match a stored template.           |
| `attachment`      | No          | One binary attachment; filename and MIME type are required.          |

Additional request rules:

- Exactly one body source is required: `content`, `template` with
  `templateData`, or `templateId` with `templateData`. Sending none, more than
  one, a template without data, or data without a template returns `ERROR` with
  `TEMPLATE_VALIDATION_ERROR`.
- `templateData` is always required with `template` or `templateId`, even when
  the template has no variables; use `{}` in that case. For an inline
  `template`, it is a structured-clone plain object with string values only.
  For `templateId`, it may contain nested objects, arrays, strings, finite
  numbers, booleans, and null; functions, symbols, bigints, non-finite numbers,
  class instances, and circular references are rejected.
- Unknown fields are rejected. Do not send transport metadata, provider names,
  source kinds, or caller identities; FMail sets those itself.
- Addresses are normalized to lowercase. The sender and recipient are
  HMAC-hashed before persistence.
- Exactly one attachment is accepted. The filename must not contain path
  separators, traversal sequences, control characters, or unsafe header
  characters.
- Blocked attachment extensions and MIME types are rejected, including
  executables, scripts, HTML, and SVG.
- The decoded total size of all text fields plus the attachment must not exceed
  `MAX_MESSAGE_BYTES` (20 MB by default). The attachment alone is also bounded
  by the same limit.
- Inline template placeholders are exactly `{{key}}` with keys matching
  `[A-Za-z_][A-Za-z0-9_]*`. Missing variables, nested paths, directives, and
  malformed or unclosed placeholders are rejected before hashing or sending.
  Inline templates are capped at 10,000 placeholders.
- Stored templates use Liquid conditionals, loops, and statements. Missing
  variables and unknown filters fail closed. An unknown `templateId` returns
  `TEMPLATE_NOT_FOUND`; a content-type mismatch or render failure returns
  `TEMPLATE_VALIDATION_ERROR`. Stored templates are admin-managed D1 content;
  there is no RPC create/update/delete method.
- Stored HTML templates escape all output. The Liquid `raw` tag/filter and
  date/random filters are rejected, so rendering is deterministic and cannot
  bypass escaping. Callers and template authors must still validate URL values
  and avoid scripts, CSS, and event-handler contexts.
- For `text/plain`, values are inserted literally. For `text/html`, inserted
  values are escaped; the template markup itself is not sanitized or rewritten.
- Rendering runs before the canonical request hash, so providers receive only
  the final normalized body and a stored template, inline template, or direct
  content with the same rendered body are the same idempotent request.
- Inserted values are not re-scanned for placeholders.
- Inline template input, the rendered body, and the aggregate message are each
  bounded by `MAX_MESSAGE_BYTES`; stored template input/output use the same
  limits plus Liquid parse/render safeguards. Exceeding a bound returns `ERROR`
  with `PAYLOAD_TOO_LARGE`.
- Inline templates, caller-supplied template data, rendered bodies, and subjects
  are excluded from D1 and logs. Admin-managed stored template content and IDs
  are persisted in D1; caller data and rendered output are not.

## Result

```ts
type Broker = "aws-ses" | "cloudflare-email";

type SendStatus = "PENDING" | "SENT" | "FAILED" | "UNKNOWN" | "ERROR";

type FmailErrorCode =
  | "VALIDATION_ERROR"
  | "TEMPLATE_VALIDATION_ERROR"
  | "TEMPLATE_NOT_FOUND"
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

interface SendEmailResult {
  sendId: string | null;
  status: SendStatus;
  broker: Broker | null;
  providerMessageId?: string;
  errorCode?: FmailErrorCode;
  requestId: string;
  duplicate: boolean;
}
```

### Status semantics

| Status    | Meaning                                                                                                                                       | Caller action                                                           |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `SENT`    | A provider accepted the message. `broker` and `providerMessageId` are present.                                                                | Treat as delivered to the provider.                                     |
| `FAILED`  | The provider chain ended without acceptance. `broker` is the last attempted provider and `errorCode` is the last provider error.              | A deliberate retry requires a new idempotency key.                      |
| `UNKNOWN` | Provider acceptance is unknown, usually after a timeout or transport failure. Capacity remains held. `broker` and `errorCode` are present.    | Do not retry automatically. Reconcile manually with the provider.       |
| `ERROR`   | FMail rejected the request before or during validation, or hit a configuration/internal failure. `broker` is `null`. `sendId` may be present. | Correct the request or configuration. Retry with a new key if intended. |
| `PENDING` | The idempotency key matches a request that is still in progress. No second provider call was started.                                         | Retry later with the same key; do not generate a new one.               |

`duplicate` is `true` when the result was loaded from an existing idempotency
record instead of starting a new send. `requestId` is a per-call correlation ID
and is safe to log. `sendId` is the opaque D1 record ID; it is `null` when
validation failed before a record could be created.

### Error codes

| Code                        | Scope     | Meaning                                                                   |
| --------------------------- | --------- | ------------------------------------------------------------------------- |
| `VALIDATION_ERROR`          | RPC, HTTP | Malformed or missing request fields.                                      |
| `TEMPLATE_VALIDATION_ERROR` | RPC, HTTP | Invalid body source, template, or template data; HTTP maps this to `400`. |
| `TEMPLATE_NOT_FOUND`        | RPC, HTTP | Stored template ID does not exist; HTTP maps this to `404`.               |
| `SENDER_NOT_ALLOWED`        | RPC, HTTP | Sender is not in `ALLOWED_SENDERS`.                                       |
| `RECIPIENT_NOT_ALLOWED`     | RPC, HTTP | Recipient is not in the environment allowlist.                            |
| `RECIPIENT_SYNTAX`          | RPC, HTTP | Recipient address is syntactically invalid.                               |
| `MX_LOOKUP_FAILED`          | RPC, HTTP | Recipient domain has no MX record or lookup failed.                       |
| `SUPPRESSION_LOOKUP_ERROR`  | RPC, HTTP | Suppression lookup failed; FMail fails closed.                            |
| `SUPPRESSED_RECIPIENT`      | RPC, HTTP | Recipient is on a known provider suppression list.                        |
| `PAYLOAD_TOO_LARGE`         | RPC, HTTP | Decoded message or attachment exceeds the size limit.                     |
| `UNSUPPORTED_MEDIA_TYPE`    | RPC, HTTP | Attachment extension or MIME type is blocked.                             |
| `QUOTA_EXHAUSTED`           | RPC, HTTP | Monthly quota or active broker allocation is exhausted.                   |
| `PROVIDER_REJECTED`         | RPC, HTTP | All active providers definitively rejected the message.                   |
| `PROVIDER_UNAVAILABLE`      | RPC, HTTP | Provider is unavailable or returned an ambiguous result.                  |
| `IDEMPOTENCY_CONFLICT`      | RPC, HTTP | Key was reused with a different request hash.                             |
| `ACCESS_UNAUTHORIZED`       | HTTP only | Missing or invalid Cloudflare Access JWT.                                 |
| `NOT_FOUND`                 | HTTP only | HTTP is disabled or the route does not exist.                             |
| `METHOD_NOT_ALLOWED`        | HTTP only | HTTP method other than `POST`.                                            |
| `CONFIGURATION_ERROR`       | RPC, HTTP | Worker configuration is invalid; no send was attempted.                   |
| `INTERNAL_ERROR`            | RPC, HTTP | Unexpected internal failure.                                              |

RPC never returns `ACCESS_UNAUTHORIZED`, `NOT_FOUND`, or `METHOD_NOT_ALLOWED`;
those belong to the HTTP boundary.

## Error handling

FMail returns expected failures as a `SendEmailResult` with `status: "ERROR"`,
`status: "FAILED"`, or `status: "UNKNOWN"`. It does not throw for validation,
provider, quota, or configuration outcomes. This keeps caller logic based on
`status` and `errorCode` rather than exception parsing.

The method can still reject at the platform level, for example when:

- the Service Binding is missing or points to a non-existent Worker;
- serialization exceeds the RPC limit;
- the callee crashes or the call is canceled;
- the caller's execution context ends before the result is received.

Treat a transport-level rejection as an unknown outcome. Retry with the **same**
idempotency key and the same payload. FMail will return the existing record if
the original call reached the database, avoiding a duplicate send.

Never inspect or parse error message text for control flow. Use `status`,
`errorCode`, and `duplicate`.

## Idempotency and retries

- The key is required for every RPC call.
- The canonical request hash covers sender, recipient, display name, subject,
  final body (direct or rendered), content type, and attachment metadata plus
  digest.
- Same key and same hash: returns the existing result with `duplicate: true`; no
  second provider call is made.
- Same key and different hash: returns `ERROR` with `IDEMPOTENCY_CONFLICT`.
- A `PENDING` duplicate returns `PENDING`; retry later with the same key.
- A duplicate after `UNKNOWN` returns `UNKNOWN`; it must not fall back or resend.
- A deliberate retry after `FAILED` or `ERROR` requires a new idempotency key.
- Generate a stable key per logical message, typically `crypto.randomUUID()`.
  Do not reuse a key across different content.

## Quota behavior

RPC and HTTP share the same per-environment monthly quota.

- Production defaults to 300 successful sends per UTC calendar month; staging
  defaults to 20.
- Only `SENT` counts as successful usage.
- `PENDING` and `UNKNOWN` hold capacity so concurrent calls cannot overshoot.
- `FAILED` and pre-send `ERROR` release the reservation.
- Active providers receive weighted allocations; defaults are AWS `2` and
  Cloudflare `1`. A single active provider receives the full allocation.
- Exhaustion returns `ERROR` with `QUOTA_EXHAUSTED` and no provider call.

## Serialization and size limits

Workers RPC uses structured clone semantics. The FMail request and result are
plain objects containing strings, booleans, `null`, arrays, and byte arrays.
Do not send class instances, functions, or objects with custom prototypes.

- Attachment content must be a `Uint8Array` or `ArrayBuffer`.
- Cloudflare's maximum serialized RPC message is 32 MiB.
- FMail's `MAX_MESSAGE_BYTES` limit (20 MB by default) is stricter and applies
  before any provider call.
- The 32 MiB limit covers the entire serialized call, not just the attachment.
  Keep well below it; provider-specific encoded-size checks also apply.

## Security model

- A Service Binding is a capability. Only Workers in the same Cloudflare account
  that declare a binding can call the entrypoint.
- RPC callers must be explicitly allowlisted by deployment configuration. A
  Service Binding alone is not the authorization model.
- No public route, Access JWT, or HTTP authentication is involved in RPC.
- FMail sets `source.kind = "internal"` and `source.identityHmac = null`. Callers
  cannot override the source, broker, or identity through the request body.
- Input validation, sender and recipient allowlists, MX checks, suppression
  checks, quota, and idempotency are enforced for RPC exactly as for HTTP.
- Inline template rendering performs own-property string lookup only and does
  not resolve nested paths. Stored Liquid templates resolve nested JSON paths
  and support conditionals/loops, but do not load code or modules, access the
  filesystem or network, or use includes/layouts/partials; `raw` and
  date/random filters are rejected.
- Never put credentials, tokens, or secrets in the request. FMail does not log
  request bodies, templates, template data, rendered output, addresses,
  subjects, attachments, or raw provider responses.
- Each environment has its own Worker, D1 database, sender identity, secrets,
  and quota. Do not share bindings across environments.

## Compatibility and versioning

The contract version is `1.3.0`.

- Version `1.1.0` adds the optional inline `template`/`templateData` body
  source.
- HTTP API version `1.2.0` changes only the HTTP error body to RFC 9457 Problem
  Details.
- Version `1.3.0` adds admin-managed stored Liquid templates via `templateId`
  and the `TEMPLATE_NOT_FOUND` error. Inline and direct callers are unchanged.
- Additive optional fields may be introduced in a backward-compatible way. FMail
  rejects unknown fields, so a caller must not send a field until the target
  Worker accepts it. Deploy the callee Worker before callers use template fields.
- Removing or renaming a field, changing a status meaning, or changing an error
  code requires a contract version change and coordinated caller migration.
- The TypeScript types in this document and the entrypoint source are the
  source of truth. [`schema/fmail.capnp`](../schema/fmail.capnp) is a
  recommended reference schema that tracks the contract version; it is not
  loaded by Workers RPC.
- Deploy callers and FMail in an order that keeps the binding contract
  compatible. Use staging before production.

## Cap'n Proto reference schema

[`../schema/fmail.capnp`](../schema/fmail.capnp) mirrors this contract in the
Cap'n Proto schema language, which is the wire protocol underneath Workers RPC.
It is recommended for documentation and interoperability, not required:

- It is **non-normative**. Workers RPC does not read it; this document's
  TypeScript types and `src/index.ts` are authoritative.
- It tracks the contract version (`const contractVersion`) and uses permanent
  field numbers. Add new members with the next number; never renumber or
  retype existing fields.
- It covers the shared send input (direct content, inline template, stored
  template), the result, error codes, the HTTP problem body, and server-set
  request source metadata.
- Optional TypeScript fields (`fromDisplayName`, `attachment`, `broker`,
  `errorCode`, `sendId`, `providerMessageId`, `identityHmac`) use wrapper
  structs because Cap'n Proto has no nullable fields. An unset wrapper means
  `undefined` or `null`.
- It expresses structure only. Lengths, patterns, byte limits, allowlists, and
  provider configuration are enforced in `src/domain/validation.ts` and
  `src/config.ts`, not by the schema.

Mapping of the main types:

| Cap'n Proto                          | TypeScript                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------- |
| `SendEmailInput`                     | `SendEmailRequest \| TemplateSendEmailRequest \| StoredTemplateSendEmailRequest` |
| `SendEmailInput.body.content`        | `content: string`                                                                |
| `SendEmailInput.body.inlineTemplate` | `template` + `templateData: Record<string, string>`                              |
| `SendEmailInput.body.storedTemplate` | `templateId` + `templateData: TemplateData`                                      |
| `SendEmailResult`                    | `SendEmailResult`                                                                |
| `ErrorCode`                          | `FmailErrorCode`                                                                 |
| `Problem`                            | HTTP `application/problem+json` body                                             |
| `RequestSource`                      | `RequestSource` used in D1 records                                               |

Enum values use camelCase in Cap'n Proto and map to the TypeScript string
literals shown in comments (for example `awsSes` is `"aws-ses"`).

Validate locally with the Cap'n Proto compiler when available:

```sh
capnp compile -o- schema/fmail.capnp
```

## Related documents

- [`api-contract.md`](api-contract.md): shared request/result rules and the HTTP
  boundary.
- [`../openapi.yaml`](../openapi.yaml): machine-readable HTTP contract.
- [`../schema/fmail.capnp`](../schema/fmail.capnp): recommended Cap'n Proto
  reference schema for the send contract.
- [`architecture.md`](architecture.md): request path and component boundaries.
- [`data-and-privacy.md`](data-and-privacy.md): stored metadata and privacy
  rules.
