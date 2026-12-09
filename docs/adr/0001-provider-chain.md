# ADR 0001: Provider chain, quota, and duplicate prevention

- **Status:** Accepted and implemented
- **Date:** 2026-12-06
- **Owners:** FMail maintainers
- **Related:** [`../architecture.md`](../architecture.md), [`../schema-plan.md`](../schema-plan.md), [`../api-contract.md`](../api-contract.md)

## Context

FMail must send a small volume of email, at most 300 successful sends per month in production and 20 in staging, from a Cloudflare Worker. It must support AWS SES and Cloudflare Email Service, but only one provider may send a given email. Cloudflare must be available as a fallback while remaining disabled in initial production.

The service must validate recipients before sending, prevent duplicate delivery on retries and timeouts, record which broker handled each send, and retain only minimal metadata.

## Decision

1. **One Worker, two adapters.** A single Worker contains the application service and provider adapters. Separate provider Workers are deferred.
2. **AWS first.** The default chain is `aws-ses` then `cloudflare-email`.
3. **Cloudflare disabled initially.** Production starts with AWS enabled and Cloudflare disabled.
4. **Configurable provider weights.** Each environment has its own limit: 300 successful sends per UTC month in production and 20 in staging. Active providers receive a weighted allocation; defaults are AWS `2/3` and Cloudflare `1/3`, expressed as weights `2` and `1`.
5. **Only successes count.** `SENT` consumes quota. `FAILED` and pre-send `ERROR` release the reservation. `PENDING` and `UNKNOWN` hold capacity but do not count as successful usage.
6. **Atomic reservation.** D1 performs a single conditional insert for idempotency and quota. Read-then-write checks are forbidden.
7. **Required idempotency key.** The canonical request hash detects key reuse with different content.
8. **No fallback after ambiguity.** A timeout or unknown provider result becomes `UNKNOWN` and stops the chain. It is never retried automatically against another provider.
9. **Pre-send validation only.** Syntax, MX, MIME, size, sender allowlist, and known suppression lists are checked before the first provider call. Post-send bounce ingestion is out of scope.
10. **Suppression failure is terminal.** A suppression lookup failure produces `ERROR` and blocks sending.
11. **Metadata-only storage.** D1 stores opaque IDs, HMAC addresses, plaintext domains, source HMAC, broker, status, bounded error code, quota fields, and timestamps. It stores no message payload.
12. **Six-month retention.** D1 records expire after six months.
13. **20 MB limit.** The decoded total message, including the attachment, and each attachment are capped at 20 MB, subject to stricter provider limits.
14. **HTTP disabled by default.** When enabled, HTTP accepts multipart only and requires a validated Cloudflare Access JWT. Local development may use an explicit `ENVIRONMENT=local` auth bypass; deployed profiles reject it.
15. **Configurable AWS region.** `AWS_SES_REGION` is read from the Cloudflare environment.
16. **Isolated environments.** Staging and production use separate Worker environments, D1 databases, sender identities, secrets, API tokens, and quota state. Staging is recipient-restricted.
17. **Per-environment SES configuration sets.** `AWS_SES_CONFIGURATION_SET` is optional and forwarded to SES v2 send requests when configured.

## Consequences

### Positive

- Simple operational model for a very small volume.
- Provider fallback without a queue or orchestration service.
- Duplicate prevention is explicit and auditable.
- Quota cannot be overshot by concurrent requests if the reservation is implemented atomically.
- D1 exposure is limited to pseudonymous metadata.
- Cloudflare can be enabled without a code change.

### Negative

- Synchronous provider latency is part of the request.
- `UNKNOWN` outcomes require manual reconciliation.
- Held reservations can temporarily reduce available capacity.
- Weighted allocation adds configuration complexity.
- Six-month retention still requires privacy review and backup coordination.
- A single Worker is a single deployment boundary for both providers.
- Environment isolation means quota is accounted per environment, not across all environments combined.

### Operational rules

- Never increase quota to work around duplicate or stuck reservations.
- Never retry an `UNKNOWN` automatically.
- Never log or store message payloads to diagnose a provider issue.
- Disable a provider through configuration before changing code.
- Treat `ADDRESS_HASH_KEY` rotation as a data migration.

## Alternatives considered

### Separate provider Workers

Stronger isolation and independent deployment, but more bindings, contracts, secrets, and observability for 300 sends/month. Rejected for the first release.

### Queue or Durable Object coordinator

Better serialization and asynchronous retry control, but changes response semantics and adds operational components. Deferred until volume or concurrency requires it.

### Send through both providers

Rejected. It violates the requirement that only one provider sends and creates duplicate-delivery risk.

### Count only successful sends without reservations

Rejected. Concurrent requests could exceed the global limit before successes are recorded.

### Fall back after timeout

Rejected. A timeout may mean the provider accepted the message; fallback could duplicate delivery.

### Store full message for audit

Rejected. It creates unnecessary privacy and security exposure. Opaque metadata is sufficient for quota and reconciliation.

## Follow-ups

1. Confirm GitLab and GitHub URLs and initialize the repository through the Git skill.
2. Implement D1 migrations and concurrency tests.
3. Validate AWS SES and Cloudflare Email Service limits per environment.
4. Complete security and privacy reviews.
5. Define the `UNKNOWN` reconciliation owner and procedure.
6. Verify retention behavior for D1 backups and provider logs.
