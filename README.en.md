# FMail

FMail is a small email-sending service running on Cloudflare Workers. It exposes one send interface through Service Binding RPC and, optionally, through an HTTP multipart endpoint authenticated with Cloudflare Access. Sending uses an ordered provider chain, with AWS SES first and Cloudflare Email Service as a fallback.

> **Current state:** planning scaffold. This repository does not yet contain application code, migrations, behavior tests, pinned dependencies, or Git remote configuration.

## Purpose

- Send at most 300 successful emails per month, with a global limit.
- Prefer AWS SES in production.
- Keep Cloudflare Email Service disabled in initial production.
- Validate sender, recipient, domain, content, and attachments before sending.
- Prevent duplicates on retries and timeouts.
- Record minimal send metadata in D1 for six months.
- Never store message bodies, subjects, attachments, or plaintext email addresses.

## Architecture

```text
Authorized caller
   ├─ Service Binding RPC ──────────────► source = internal
   └─ HTTP multipart + Cloudflare Access ► source = http + user
                         │
                         ▼
                     FMail Worker
                         │
              normalize and validate
                         │
          D1 quota and idempotency reservation
                         │
                     AWS SES
                         │ definite failure
              Cloudflare Email Service
                         │
                  record outcome
```

The Worker has no public route by default. HTTP must only be enabled with Cloudflare Access authentication, rate limiting, and bounded multipart parsing.

## Send contract

The fields below are shared by RPC and HTTP. The full contract is in [`docs/api-contract.md`](docs/api-contract.md).

| Field | Required | Description |
| --- | --- | --- |
| `idempotencyKey` | Yes | Opaque key used to prevent duplicate sends. |
| `from` | Yes | Allowed and verified sender address. |
| `fromDisplayName` | No | Display name shown in the email. |
| `to` | Yes | One recipient in the initial scope. |
| `subject` | Yes | Email subject. |
| `content` | Yes | Plain-text or HTML body. |
| `contentType` | Yes | `text/plain` or `text/html`. |
| `attachment` | No | One bounded binary attachment. |

The maximum decoded message size, including the attachment, is **20 MB**. Each attachment must also respect that limit.

## Pre-send validation

- Sender and recipient syntax using a Workers-compatible library.
- Lowercase domain normalization.
- MX lookup for the recipient domain.
- Known provider suppression-list checks where available.
- Rejection of CR/LF header injection, unsafe filenames, and unsupported MIME types.
- Total and per-attachment size limits.
- Sender restricted to configured identities.

A suppression lookup failure produces status `ERROR` and must not proceed to sending. There is no post-send bounce processing in this version.

## Providers, chain, and quotas

- Default order: `aws,cloudflare`.
- Initial production: AWS enabled; Cloudflare disabled.
- Default quota split: AWS `2/3` and Cloudflare `1/3`, expressed as weights `2` and `1`.
- The global quota is 300 **successful** sends per month.
- Only successful sends consume quota.
- Definite failures release the reservation.
- Ambiguous results remain `UNKNOWN` and hold a temporary reservation until reconciliation; they do not count as successes.
- A timeout must never trigger the next provider automatically.
- Reusing the same `idempotencyKey` returns the existing result and never resends.
- Reusing the key with different content is rejected.

## Data and retention

D1 stores only operational metadata:

- opaque send and attempt identifiers;
- sender and recipient address HMACs;
- normalized domains in plaintext;
- HMAC of the HTTP user identity;
- provider, status, bounded error code, and timestamps;
- quota period and reservation state.

It does not store bodies, subjects, attachments, plaintext addresses, credentials, or raw provider responses. Records are removed after **six months** by the retention job.

## Security

- AWS credentials and the HMAC key are Worker secrets, never public variables, source code, D1, or logs.
- HTTP requires Cloudflare Access and JWT validation.
- RPC relies on Service Binding and an explicit caller allowlist.
- Logs contain only an opaque ID, source, provider, status, duration, and bounded error code.
- Test data must be synthetic.

Lawful basis, international transfers, provider retention, backups, and data-subject rights still require privacy review before production.

## Repository layout

```text
.
├── .env.example
├── README.md
├── README.en.md
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── eslint.config.mjs
├── .prettierrc.json
├── wrangler.jsonc
├── docs/
│   ├── project-plan.md
│   ├── architecture.md
│   ├── api-contract.md
│   ├── schema-plan.md
│   ├── data-and-privacy.md
│   ├── operations.md
│   └── adr/0001-provider-chain.md
└── openapi.yaml
```

## Local development

Planned prerequisites:

- Node.js 22 or later.
- Wrangler.
- A Cloudflare account with D1 and Email Service, when applicable.
- AWS SES credentials with least-privilege permissions, only for controlled-environment testing.

Dependencies are not pinned yet. After the implementation slice, the intended commands are:

```sh
npm install
npm run typecheck
npm test
npm run lint
npm run format
npm run dev
```

Tests must run offline with local D1, fake providers, and a fake MX resolver. No default test may call AWS, Cloudflare, or external DNS.

## Configuration

Environment variables are documented in [`.env.example`](.env.example). Production values belong in the Cloudflare environment, and secrets must use `wrangler secret put`.

| Variable | Purpose |
| --- | --- |
| `EMAIL_PROVIDER_ORDER` | Provider chain order. |
| `AWS_SES_ENABLED` | Enables AWS SES. |
| `CLOUDFLARE_EMAIL_ENABLED` | Enables Cloudflare Email Service. |
| `AWS_QUOTA_WEIGHT` | AWS quota weight. |
| `CLOUDFLARE_QUOTA_WEIGHT` | Cloudflare quota weight. |
| `MONTHLY_EMAIL_LIMIT` | Global monthly successful-send limit. |
| `MONTHLY_EMAIL_WARN_THRESHOLD` | Quota warning threshold. |
| `MAX_MESSAGE_BYTES` | Decoded message size limit. |
| `RETENTION_MONTHS` | D1 metadata retention. |
| `AWS_SES_REGION` | Environment-configurable AWS SES region. |
| `ALLOWED_SENDERS` | Allowed sender identities. |
| `HTTP_API_ENABLED` | Enables the optional HTTP interface. |

Planned secrets: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `ADDRESS_HASH_KEY`, `CLOUDFLARE_ACCESS_AUDIENCE`, and `CLOUDFLARE_ACCESS_ISSUER`.

## Version control

The project will use GitLab as the source of truth and GitHub as a mirror. Local initialization and remote configuration require confirmed repository URLs and a separate approval through the Git skill. No commit, push, or remote repository creation has been performed.

## Documentation

- [Project plan](docs/project-plan.md)
- [Architecture](docs/architecture.md)
- [API contract](docs/api-contract.md)
- [D1 schema plan](docs/schema-plan.md)
- [Data and privacy](docs/data-and-privacy.md)
- [Operations](docs/operations.md)
- [ADR 0001: provider chain](docs/adr/0001-provider-chain.md)
- [HTTP OpenAPI contract](openapi.yaml)

## Current limitations

- No application code.
- No D1 migrations.
- No behavior tests.
- No CI/CD or infrastructure as code.
- No Git remotes configured.
- No Cloudflare or AWS resource created or changed.
