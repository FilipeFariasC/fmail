# FMail architecture

## Context

FMail is a single Cloudflare Worker that sends one email per request. It exists to keep a very small sending volume simple while still providing provider fallback, pre-send validation, duplicate protection, and an auditable record of which broker handled each send.

The design target is 300 successful sends per month in production and 20 in staging. This is small enough that a synchronous request path with D1 persistence is preferable to queues or Durable Objects. The architecture can add asynchronous reconciliation later without changing the external contract.

## Request path

```mermaid
flowchart TD
    A[Authorized RPC caller] -->|Service Binding| C[FMail Worker]
    B[HTTP client] -->|Cloudflare Access JWT| C
    C --> D[Normalize request]
    D -->|invalid| R[ERROR response]
    D --> E[Allowlist checks]
    E -->|not allowed| R
    E --> F[Idempotency lookup]
    F -->|existing result| G[Return existing result]
    F -->|new request| P[MX and suppression validation]
    P -->|invalid| R
    P --> H[Atomic D1 quota reservation]
    H -->|quota unavailable| Q[QUOTA_EXHAUSTED]
    H --> I[AWS SES adapter]
    I -->|definite failure| J[Cloudflare Email adapter]
    I -->|success| K[Record SENT]
    J -->|success| K
    J -->|definite failure| L[Record FAILED]
    I -->|ambiguous| M[Record UNKNOWN]
    J -->|ambiguous| M
    K --> N[Return result]
    L --> N
    M --> N
```

## Implementation map

- `src/index.ts`: WorkerEntrypoint RPC, HTTP dispatch, and scheduled retention.
- `src/config.ts`: environment parsing, provider activation, and weighted quota allocation.
- `src/app/email-service.ts`: send orchestration, delivery chain, and outcome recording.
- `src/app/pre-send-pipeline.ts`: static pre-send stage chain shared by RPC and HTTP.
- `src/app/container.ts`: dependency composition.
- `src/domain/`: types, validation, HMAC/request hashing, quota, time, and errors.
- `src/http/`: Cloudflare Access verification, multipart parsing, and HTTP response mapping.
- `src/mx/`: MX resolver contract and DNS-over-HTTPS implementation.
- `src/providers/`: AWS SES and Cloudflare Email adapters.
- `src/storage/`: repository contracts and D1 implementations.
- `src/templates/`: LiquidJS adapter for stored-template rendering.
- `migrations/0001_initial.sql`: executable send/attempt schema.
- `migrations/0002_stored_templates.sql`: admin-managed stored-template schema.

## Components

### Entrypoints

- **RPC:** `WorkerEntrypoint` method used through a Service Binding. The server sets `source.kind = "internal"`. The interface is defined in [`rpc-contract.md`](rpc-contract.md).
- **HTTP:** optional `POST /send` multipart endpoint. It is disabled unless `HTTP_API_ENABLED=true`; cloud staging and production keep it disabled, and enabling it requires a Cloudflare Access JWT. When enabled, the endpoint requires a valid Access JWT and derives the source identity from the `sub` claim. Local `mise run dev-staging` uses an explicit `ENVIRONMENT=local` bypass; configuration rejects the bypass in deployed profiles.

Entrypoints only parse and authenticate transport input. They do not contain provider policy or validation rules. The HTTP adapter parses the `templateData` JSON text part into a plain object; RPC receives the structured object directly. Both converge on the same domain validation and rendering path.

### Application service

Owns one send use case. The pre-send stages are composed once in a static pipeline; delivery starts only after a prepared context leaves it:

1. Normalize and validate the request, select exactly one body source, and render inline or stored templates.
2. Compute the HMAC fingerprint and canonical request hash from the final body.
3. Enforce the sender and recipient allowlists.
4. Check idempotency before DNS or suppression work.
5. Validate the recipient MX record and provider suppression lists.
6. Select the active provider chain and broker allocation.
7. Reserve quota atomically.
8. Invoke providers in order.
9. Persist attempts and the terminal outcome.
10. Return the shared result contract.

Delivery, quota reservation, and provider fallback stay outside the pipeline because they branch on provider state rather than continue a linear validation chain.

### Provider port

```ts
type ProviderResult =
  | { kind: "accepted"; messageId: string }
  | { kind: "rejected"; code: string }
  | { kind: "ambiguous"; code: string };

interface EmailProvider {
  readonly broker: "aws-ses" | "cloudflare-email";
  send(message: NormalizedEmail): Promise<ProviderResult>;
}
```

- `accepted` terminates the chain.
- `rejected` means the provider definitely did not accept the message and the next provider may be tried.
- `ambiguous` means acceptance is unknown. The chain stops and the send becomes `UNKNOWN`.

### AWS SES adapter

- Uses the configured `AWS_SES_REGION`.
- Uses the optional `AWS_SES_CONFIGURATION_SET` when configured.
- Uses least-privilege credentials from Worker secrets.
- Uses a raw MIME message when an attachment or HTML alternative requires it.
- Enforces the SES-specific encoded-message limit before calling the API.
- Maps authentication, validation, throttling, suppression, and transient failures into bounded provider codes.
- Must not log credentials, raw MIME, addresses, or provider response bodies.

### Cloudflare Email adapter

- Uses the `send_email` binding.
- Uses structured `send()` with `from`, `to`, `subject`, `html`/`text`, and `attachments`.
- Uses `EmailAddress` objects only when a display name is present.
- Maps Cloudflare error codes into the same bounded provider taxonomy.
- Remains disabled by default in production.

### D1 repository

Owns:

- idempotency lookup and request-hash conflict detection;
- atomic quota reservations;
- provider attempt records;
- terminal status and broker;
- retention cleanup.

D1 is the only persistent store. No message payload is stored.

## Provider chain

Default order:

```text
aws-ses → cloudflare-email
```

Rules:

1. A provider is active only when enabled, configured, and valid for the environment.
2. At least one active provider is required.
3. The chain follows `EMAIL_PROVIDER_ORDER` after filtering inactive providers.
4. A provider whose broker allocation is exhausted is skipped.
5. `accepted` ends the chain.
6. `rejected` allows the next provider.
7. `ambiguous` ends the chain with `UNKNOWN`.
8. If every active provider rejects, the outcome is `FAILED`.
9. Configuration errors prevent startup or request handling; they never cause an unvalidated send.

## Quota model

### Semantic rule

The monthly limit is **per environment**: 300 successful sends in production and 20 in staging. Capacity is protected with reservations because concurrent requests must not overshoot the limit. Each environment has separate D1 quota state.

### Reservation states

| State      | Meaning                                  | Counts against capacity |
| ---------- | ---------------------------------------- | ----------------------- |
| `HELD`     | Request is pending or ambiguous          | Yes                     |
| `CONSUMED` | Send succeeded                           | Yes                     |
| `RELEASED` | Send failed or ended in pre-send `ERROR` | No                      |

`UNKNOWN` stays `HELD` until an operator reconciles it. It does not count as a successful send.

### Weighted allocation

```text
active providers = enabled and valid providers
weight sum = sum(active provider weights)
broker limit = floor(global limit × broker weight / weight sum)
remainder = global limit - sum(broker limits)
```

The remainder is assigned in provider order. With the default `2:1` weights and both providers active:

```text
AWS: 200
Cloudflare: 100
Total: 300
```

With only AWS active, AWS receives 300. With only Cloudflare active, Cloudflare receives 300.

### Atomic reservation

The repository performs a single conditional insert (or equivalent atomic statement) that checks both the global and broker limits. A read-then-write sequence is forbidden because concurrent isolates can overshoot.

If the preferred provider has no allocation left, the next active provider is considered. Global exhaustion returns `QUOTA_EXHAUSTED`.

## Idempotency and duplicate prevention

- `idempotencyKey` is required.
- The canonical request hash covers all semantic request fields, including a digest of the attachment bytes.
- The D1 record stores an HMAC of the idempotency key and the request hash.
- A duplicate key with the same hash returns the existing result.
- A duplicate key with a different hash returns `IDEMPOTENCY_CONFLICT`.
- A `PENDING` duplicate returns `PENDING`.
- A retry after `UNKNOWN` returns the existing `UNKNOWN`; it never sends again automatically.
- A retry after `FAILED` returns the existing failure; a new key is required for a deliberate retry.
- A retry after `ERROR` returns the existing error; a new key is required after fixing the cause.

The provider call must occur only after the idempotency record exists. This prevents two concurrent identical requests from both sending.

## Pre-send validation

Validation is performed before the first provider call:

- sender and recipient syntax via a vetted Workers-compatible library;
- lowercase domain normalization;
- recipient MX lookup through a bounded DNS adapter;
- known suppression-list checks where the provider exposes them;
- allowed-sender identity check and optional recipient allowlist;
- configuration checks for provider selection and quotas;
- content-type check;
- exactly-one-body-source check (`content`, `template`, or `templateId`, each with the required data);
- inline `{{key}}` rendering with string-only data and missing-variable rejection;
- stored-template lookup, content-type match, Liquid rendering with nested data, denied `raw`/include/date filters, and HTML escaping;
- template input, rendered-output, placeholder-count, depth, and render-limit guards;
- header injection rejection;
- filename and MIME validation;
- total decoded size and per-attachment size;
- recipient count and field limits.

No post-send bounce ingestion is in scope. MX and suppression checks run after the idempotency lookup, so a duplicate never triggers new DNS or suppression calls. A suppression lookup failure is terminal `ERROR` and blocks sending. The DoH adapter calls the Worker's global `fetch` as a free function (never as a method of another object) and keeps constructor injection for tests; transport, HTTP, and DNS-status failures become terminal `MX_LOOKUP_FAILED` without a provider call.

## Storage

D1 stores send metadata plus admin-managed stored templates:

- opaque send and attempt IDs;
- HMACs of sender, recipient, idempotency key, request, and HTTP identity;
- plaintext normalized domains;
- content type;
- status, broker, bounded error code;
- quota period, broker allocation, reservation state;
- timestamps and expiry.

For send requests it does not store the message body, rendered output, inline template, caller template data, subject, attachment, plaintext address, raw provider response, or credentials. The separate `stored_templates` table intentionally persists administrator-authored template content and content type; it has no caller data or rendered output. See [`schema-plan.md`](schema-plan.md) and [`data-and-privacy.md`](data-and-privacy.md).

## Security boundaries

| Boundary                   | Control                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------- |
| RPC caller to Worker       | Service Binding, explicit caller allowlist, no public route                                           |
| Stored templates           | Admin-managed D1 only; no create/update/delete API; curated Liquid with denied escape/file/date tags  |
| HTTP client to Worker      | Cloudflare Access JWT validation (except local dev bypass), disabled by default, platform rate limits |
| Worker to AWS              | HTTPS, SigV4, least-privilege IAM, region from environment                                            |
| Worker to Cloudflare Email | Restricted `send_email` binding, verified sender domain                                               |
| Worker to D1               | Bound parameter queries, no payload storage                                                           |
| Logs                       | Opaque IDs and bounded codes only; no PII or secrets                                                  |
| Secrets                    | Worker secrets, rotation, no config/source/log exposure                                               |

## Environments

- **Local:** top-level Wrangler config, workerd/Miniflare, local D1, fake providers, fake DNS resolver.
- **Staging:** `--env staging`, separate `fmail-staging` Worker, `fmail-staging` D1, restricted test sender/recipient, separate secrets, AWS identity, and region; quota 20.
- **Production:** `--env production`, separate `fmail-production` Worker, `fmail-production` D1, production secrets, AWS identity, and region; AWS enabled and Cloudflare disabled initially; quota 300.

No environment shares secrets, databases, sender identities, API tokens, or quota state. See [`deployment.md`](deployment.md) for the setup recipe.

## Observability

Required signals:

- send count by status and broker;
- quota consumption, held reservations, and warning threshold;
- provider latency and bounded error code;
- unknown results requiring reconciliation;
- suppression lookup failures;
- D1 errors;
- Access authentication failures;
- retention job success and deleted row count.

Logs must not contain addresses, subjects, content, templates, template data, rendered output, attachments, tokens, or raw provider errors.

## Deployment and rollback

1. Validate provider configuration.
2. Apply D1 migrations before deploying code that requires them.
3. Deploy with the new provider disabled if its setup is incomplete.
4. Verify health, configuration, and a synthetic send in a controlled environment.
5. Roll back the Worker version if error rates or duplicate signals rise.
6. Disable a provider through environment configuration as the first mitigation.

## Related documents

- [`project-plan.md`](project-plan.md)
- [`api-contract.md`](api-contract.md)
- [`rpc-contract.md`](rpc-contract.md)
- [`schema-plan.md`](schema-plan.md)
- [`data-and-privacy.md`](data-and-privacy.md)
- [`deployment.md`](deployment.md)
- [`manual-cloud-setup.md`](manual-cloud-setup.md)
- [`diagrams/README.md`](diagrams/README.md)
- [`operations.md`](operations.md)
- [`adr/0001-provider-chain.md`](adr/0001-provider-chain.md)
