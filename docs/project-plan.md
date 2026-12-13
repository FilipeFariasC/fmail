# FMail project plan

## Status

Initial implementation complete. This document records the approved scope and the handoffs used to build it. Staging and production Workers are deployed; production sending validation, security review, and privacy approval are still pending.

## Verification evidence

- `yarn run check` passes: TypeScript, ESLint, Prettier, and the offline Vitest suite.
- `wrangler deploy --dry-run` builds the Worker and resolves the D1 and `send_email` bindings.
- Tests use local D1, fake providers, and a fake MX resolver; no live provider calls.

## Objective

Build FMail: a small Cloudflare Worker that sends one email per request through an ordered provider chain. AWS SES is the primary provider. Cloudflare Email Service is a configurable fallback and is disabled in initial production. The same send contract is exposed through Service Binding RPC and, optionally, an authenticated HTTP multipart endpoint.

## Non-goals

- Campaigns, marketing automation, scheduling, or bulk delivery.
- Public template CRUD, a template management UI, partials/layouts/includes, and
  arbitrary custom filters. Stored templates are admin-managed D1 records;
  Liquid conditionals, loops, and statements are supported.
- Inbound email routing or post-send bounce ingestion.
- A user interface.
- A general-purpose SMTP relay.
- Multi-tenant billing or self-service onboarding.
- Queues, Durable Objects, or separate provider Workers in the first release.

## Hard constraints

| Constraint                    | Value                                                                        |
| ----------------------------- | ---------------------------------------------------------------------------- |
| Monthly limit per environment | Production 300 successful sends; staging 20                                  |
| Provider order                | AWS SES, then Cloudflare Email Service                                       |
| Initial production providers  | AWS enabled; Cloudflare disabled                                             |
| Provider quota weights        | AWS `2/3`, Cloudflare `1/3`, configurable as weights `2` and `1`             |
| Maximum decoded message size  | 20 MB total, including attachments                                           |
| Retention                     | 6 months in D1                                                               |
| Environments                  | Local, staging, and production with independent resources and quotas         |
| HTTP                          | Multipart only; disabled by default; Cloudflare Access required when enabled |
| RPC                           | Service Binding RPC; caller allowlist required                               |
| Content                       | `text/plain` or `text/html`                                                  |
| Recipient count               | One per request in v1                                                        |
| Attachments                   | One optional bounded binary attachment                                       |
| AWS region                    | Configurable through the Cloudflare environment                              |
| SES configuration set         | Optional per environment; forwarded to SES v2 when configured                |

## Confirmed product decisions

1. FMail is the application name.
2. AWS SES is attempted first.
3. Cloudflare Email Service is disabled in initial production.
4. Provider enablement and quota weights are configuration, not code changes.
5. The global quota counts only successful sends.
6. Weighted broker allocation is recomputed from active providers.
7. Ambiguous provider results are `UNKNOWN` and do not fall back automatically.
8. Idempotency keys prevent duplicate sends after timeouts and retries.
9. Only pre-send validation is in scope.
10. Known suppression lookup failure produces `ERROR` and blocks sending.
11. Sender and recipient addresses are HMAC-hashed; domains are stored in plaintext.
12. The deployed HTTP source identity is derived from a validated Cloudflare Access JWT; local development uses an explicit environment-gated bypass.
13. D1 stores send metadata and admin-managed stored templates; caller message content and rendered output are not stored.
14. GitLab is the primary remote and GitHub is the mirror; both are configured.
15. Staging and production use separate Workers, D1 databases, sender identities, secrets, API tokens, and quotas.
16. Each environment may reference its own optional SES configuration set.
17. Inline templates use flat `{{key}}` substitution with string-only data. Stored templates are admin-managed Liquid records addressed by `templateId`, with nested JSON data, conditionals, loops, and statements. HTML output is escaped; `raw`, include/layout/partial, and date/random constructs are rejected. Rendering is deterministic, runs before idempotency hashing, and is not a sanitizer.

## Acceptance criteria

| ID    | Criterion                                                                                                                                     | Verification level    |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| AC-01 | RPC and HTTP normalize to one request contract.                                                                                               | Contract test         |
| AC-02 | Required fields are enforced and optional fields remain optional.                                                                             | Unit test             |
| AC-03 | `contentType` accepts only `text/plain` and `text/html`.                                                                                      | Unit test             |
| AC-04 | `from` must match configured sender identities.                                                                                               | Unit/integration      |
| AC-05 | Syntax, MX, MIME, size, and suppression checks run before provider calls.                                                                     | Unit/integration      |
| AC-06 | Suppression lookup failure records `ERROR` and does not send.                                                                                 | Integration           |
| AC-07 | Disabled providers are skipped.                                                                                                               | Unit test             |
| AC-08 | At least one valid provider is required.                                                                                                      | Config test           |
| AC-09 | Active-provider weights normalize to the global quota.                                                                                        | Unit test             |
| AC-10 | AWS-only production receives the full 300 allocation.                                                                                         | Unit test             |
| AC-11 | Only successful sends consume quota.                                                                                                          | D1 integration        |
| AC-12 | Failed reservations are released.                                                                                                             | D1 integration        |
| AC-13 | Unknown results hold reservations without counting as success.                                                                                | D1 integration        |
| AC-14 | Definite failure falls through to the next provider.                                                                                          | Integration           |
| AC-15 | Success terminates the chain.                                                                                                                 | Integration           |
| AC-16 | Timeout does not fall through and remains `UNKNOWN`.                                                                                          | Integration           |
| AC-17 | Duplicate idempotency key returns the existing result.                                                                                        | Integration           |
| AC-18 | Same key with a different request hash is rejected.                                                                                           | Integration           |
| AC-19 | RPC records `internal`; HTTP records `http` and the Access identity HMAC.                                                                     | Integration           |
| AC-20 | D1 contains no raw addresses, caller bodies, subjects, attachments, or provider payloads; stored template source is the documented exception. | Integration/redaction |
| AC-21 | Records older than six months are deleted.                                                                                                    | D1 integration        |
| AC-22 | `AWS_SES_REGION` is read from the Cloudflare environment.                                                                                     | Config test           |
| AC-23 | HTTP is disabled by default and rejects unauthenticated requests when enabled.                                                                | Integration           |
| AC-24 | 20 MB total and per-attachment limits are enforced.                                                                                           | Unit/integration      |
| AC-25 | Exactly one body source is accepted; templates render before hashing and sending.                                                             | Unit/integration      |
| AC-26 | Stored templates resolve by ID, enforce content type, render bounded Liquid, and fail closed when missing or invalid.                         | Unit/integration      |

## Architecture summary

```text
RPC caller ───────────────┐
                          ▼
HTTP + Cloudflare Access → FMail Worker → validation → D1 reservation
                                                   ├─ AWS SES
                                                   └─ Cloudflare Email Service
                                                          │
                                                   D1 outcome record
```

Detailed boundaries and lifecycle are in [`architecture.md`](architecture.md).

## Delivery slices

| Slice                  | Owner               | Scope                                                                          | Verification                  |
| ---------------------- | ------------------- | ------------------------------------------------------------------------------ | ----------------------------- |
| 1. Contract and policy | `arch` / requester  | Confirm error taxonomy, quota allocation, request hash, and unknown semantics. | Design review                 |
| 2. Scaffold            | Orchestrator        | Create this documentation and configuration scaffold only.                     | Manifest and read-back review |
| 3. Validation core     | `dev`               | Pure normalization, validation, canonical request hash, provider policy.       | Offline unit tests            |
| 4. Persistence         | `dba`               | D1 schema, migrations, atomic reservation, idempotency, retention cleanup.     | Local D1 concurrency tests    |
| 5. AWS adapter         | `dev`               | SES signing, region selection, raw MIME, bounded errors.                       | Fake SES contract tests       |
| 6. Cloudflare adapter  | `dev`               | Email Service binding adapter and error mapping.                               | Binding fake tests            |
| 7. Entrypoints         | `dev`               | RPC, optional HTTP, Access JWT validation, source recording.                   | Integration tests             |
| 8. Operations          | `sysadmin`          | Environments, D1, Access, SES, IAM, secrets, alerts, rollback.                 | Dry-run and staging checks    |
| 9. Security review     | `sec`               | Auth, MIME, secrets, quotas, timeout behavior, redaction.                      | Findings resolved or accepted |
| 10. Privacy review     | `privacy`           | Retention, HMAC, processors, transfers, DSR.                                   | Findings resolved or accepted |
| 11. QA                 | `dev` + QA guidance | Full offline acceptance suite and evidence.                                    | AC traceability report        |
| 12. Git                | Orchestrator        | Initialize `main` and configure approved GitLab/GitHub remotes.                | `git remote -v`               |

Implemented: scaffold, validation core, D1 persistence, AWS adapter, Cloudflare adapter, entrypoints, offline acceptance suite, and staging/production deployment. Pending: security review, privacy review, controlled production send validation, and production sign-off.

## Ownership boundaries

- **Application core:** validation, provider chain policy, request normalization, error taxonomy.
- **D1 repository:** persistence, atomic reservation, idempotency, retention.
- **Provider adapters:** AWS SES and Cloudflare Email Service only.
- **Entrypoints:** RPC and HTTP transport. They must not contain domain policy.
- **Operations:** Cloudflare/AWS configuration, secrets, deployment, alerts.
- **Security/privacy:** review and acceptance of residual risk.

Shared files such as `wrangler.jsonc.example`, lockfiles, migrations, and CI configuration require serialized ownership during parallel work.

## Risks

| Risk                                           | Impact                                        | Mitigation                                                                                 |
| ---------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Duplicate delivery after timeout               | Recipient receives two emails                 | `UNKNOWN` status, no automatic fallback, idempotency key                                   |
| Quota overshoot                                | More than the environment limit               | Atomic D1 reservation; held reservations for pending/unknown                               |
| Provider capability mismatch                   | AWS accepts a message Cloudflare would reject | Enforce the strictest common limits before the chain                                       |
| 20 MB input becomes larger after MIME encoding | Provider rejects oversized message            | Adapter-specific encoded-size checks before send                                           |
| Suppression lookup outage                      | Possible send to suppressed address           | `ERROR` and fail closed                                                                    |
| PII in logs or D1                              | Privacy and security exposure                 | HMAC, metadata-only schema, redaction tests                                                |
| HTTP exposure                                  | Open relay or abuse                           | Disabled default, Access JWT in deployed profiles, local-only bypass, platform rate limits |
| Secret leakage                                 | Unauthorized AWS use                          | Worker secrets, least privilege, rotation, secret scanning                                 |
| Git remote overwrite                           | Lost or misrouted history                     | Read-only preflight; never overwrite existing remotes                                      |

## Open questions

1. Confirm the sender identity or domain for the first environment.
2. Confirm the AWS SES region for each environment.
3. Confirm whether the HTTP endpoint is required in the first release.
4. Confirm the retention/deletion owner and backup handling.
5. Confirm the Cloudflare Access application, audience, and issuer values.
6. Confirm whether attachment scanning is required before production.
7. Complete the security and privacy reviews before production.
8. Create the staging and production D1 databases and provider identities described in [`deployment.md`](deployment.md) and [`manual-cloud-setup.md`](manual-cloud-setup.md).

## Definition of done

A slice is done only when:

- implementation and tests are in the same change;
- acceptance criteria are mapped to tests;
- lint, type checks, and tests pass locally;
- no secrets, PII, or generated artifacts are committed;
- documentation is updated;
- security/privacy findings are resolved or explicitly accepted;
- rollback is documented and verified where applicable.

## Handoffs

| Handoff         | Recipient                | Required input                                                |
| --------------- | ------------------------ | ------------------------------------------------------------- |
| D1 design       | `dba`                    | Schema plan, quota rules, retention, idempotency contract     |
| Provider setup  | `sysadmin`               | Environments, identities, IAM, secrets, region                |
| Security review | `sec`                    | Entrypoints, MIME handling, Access validation, provider chain |
| Privacy review  | `privacy`                | Data inventory, retention, processor regions, DSR process     |
| QA              | `dev` / testing skill    | Acceptance criteria and local test plan                       |
| Git             | Orchestrator + Git skill | GitLab URL, GitHub URL, explicit approval                     |

## Current limitations

No application code, migrations, tests, CI/CD, IaC, or Git remotes exist. No cloud resource has been created or changed.
