# FMail

FMail is a small email-sending service running on Cloudflare Workers. It exposes the same send interface through Service Binding RPC and, optionally, through an HTTP multipart endpoint authenticated with Cloudflare Access. Sending uses an ordered provider chain, with AWS SES first and Cloudflare Email Service as a fallback.

> **Current state:** initial implementation complete. The Worker, provider adapters, D1 persistence, migrations, and offline tests are in the repository. Staging and production Workers, D1 databases, and secrets are provisioned; production sending still requires controlled-send verification and security/privacy sign-off.

## Purpose

- Send at most 300 successful emails per month in production, with a per-environment limit.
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

The Worker has no public route by default. Deployed staging and production keep HTTP disabled; enable it only behind Cloudflare Access with `HTTP_API_ENABLED=true`. Local `mise run dev-staging` uses an explicit local-only bypass.

## Environments

Each profile has independent resources, credentials, and quota.

| Profile    | Wrangler           | Worker             | D1                 | Quota | HTTP                         |
| ---------- | ------------------ | ------------------ | ------------------ | ----- | ---------------------------- |
| Local      | top-level          | `fmail`            | `fmail` (local)    | 300   | disabled                     |
| Staging    | `--env staging`    | `fmail-staging`    | `fmail-staging`    | 20    | disabled (local dev: bypass) |
| Production | `--env production` | `fmail-production` | `fmail-production` | 300   | disabled                     |

Staging has no application-level recipient allowlist (`ALLOWED_RECIPIENTS` empty) and no `send_email` destination restriction, so any valid recipient is accepted subject to the 20-send quota. Sender allowlisting is enforced by the `ALLOWED_SENDERS` Worker secret. The full recipe is in [`docs/deployment.md`](docs/deployment.md).

## Send contract

The fields below are shared by RPC and HTTP. The shared contract is in [`docs/api-contract.md`](docs/api-contract.md); the Service Binding RPC contract is in [`docs/rpc-contract.md`](docs/rpc-contract.md).

| Field             | Required    | Description                                 |
| ----------------- | ----------- | ------------------------------------------- |
| `idempotencyKey`  | Yes         | Opaque key used to prevent duplicate sends. |
| `from`            | Yes         | Allowed and verified sender address.        |
| `fromDisplayName` | No          | Display name shown in the email.            |
| `to`              | Yes         | One recipient in the initial scope.         |
| `subject`         | Yes         | Email subject.                              |
| `content`         | Conditional | Plain-text or HTML body; one body source.   |
| `template`        | Conditional | Inline template with `{{key}}` variables.   |
| `templateId`      | Conditional | Stored Liquid template ID; with data.       |
| `templateData`    | Conditional | JSON object; shape depends on body source.  |
| `contentType`     | Yes         | `text/plain` or `text/html`.                |
| `attachment`      | No          | One bounded binary attachment.              |

Send exactly one body source: `content`, an inline `template` with flat
string `templateData`, or a stored `templateId` with nested JSON `templateData`.
For HTTP, `templateData` is a text part containing a JSON object. Stored
templates are admin-managed Liquid records in D1 and support conditionals,
loops, and statements; the `raw` tag/filter and date/random filters are
rejected. Missing variables, malformed inline placeholders, and unknown stored
template IDs fail before hashing or sending.

The maximum decoded message size, including the attachment, is **20 MB** (`20_000_000` bytes). AWS SES has its own 10 MB limit; larger messages may be rejected by SES and fall through to Cloudflare when it is enabled.

## Pre-send validation

- Sender and recipient syntax using a Workers-compatible library.
- Lowercase domain normalization.
- MX lookup for the recipient domain.
- Known provider suppression-list checks.
- Rejection of CR/LF header injection, unsafe filenames, and dangerous MIME types.
- Exactly one body source; templates must resolve, stored templates must match `contentType`, and inserted HTML values are escaped.
- Total and per-attachment size limits.
- Sender restricted to configured identities.

A suppression lookup failure produces status `ERROR` and must not proceed to sending. There is no post-send bounce processing in this version.

## Providers, chain, and quotas

- Default order: `aws,cloudflare`.
- Initial production: AWS enabled; Cloudflare disabled.
- Default quota split: AWS `2/3` and Cloudflare `1/3`, expressed as weights `2` and `1`.
- The quota is per environment: 300 **successful** sends per month in production and 20 in staging.
- Only successful sends consume quota.
- Definite failures release the reservation.
- Ambiguous results remain `UNKNOWN` and hold a temporary reservation until reconciliation; they do not count as successes.
- A timeout never triggers the next provider automatically.
- Reusing the same `idempotencyKey` returns the existing result and never resends.
- Reusing the key with different content is rejected with `IDEMPOTENCY_CONFLICT`.

## Data and retention

D1 stores only operational metadata:

- opaque send and attempt identifiers;
- sender and recipient address HMACs;
- normalized domains in plaintext;
- HMAC of the HTTP user identity;
- provider, status, bounded error code, and timestamps;
- quota period and reservation state.

It does not store bodies, subjects, attachments, plaintext addresses, credentials, or raw provider responses. Records are removed after **six months** by the retention job executed by the Cron Trigger.

## Security

- AWS credentials, the HMAC key, and the Cloudflare API token are Worker secrets, never public variables, source code, D1, or logs.
- HTTP requires Cloudflare Access and validates issuer, audience, signature, and expiry of the JWT.
- RPC relies on Service Binding and deployment-level binding restrictions.
- Logs contain only an opaque ID, source, provider, status, and bounded error code.
- Test data is synthetic.

Lawful basis, international transfers, provider retention, backups, and data-subject rights still require privacy review before production.

## Repository layout

```text
.
├── mise.toml
├── .env.example
├── README.md
├── README.en.md
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── eslint.config.mjs
├── .prettierrc.json
├── wrangler.jsonc.example
├── migrations/0001_initial.sql
├── openapi.yaml
├── src/
│   ├── index.ts
│   ├── config.ts
│   ├── env.ts
│   ├── app/
│   ├── domain/
│   ├── http/
│   ├── mx/
│   ├── providers/
│   ├── storage/
│   └── types/
├── test/
└── docs/
```

## Example HTML template

The generic model in `templates/template.html.example` is a static example with `{{...}}`
variables. FMail can render it when its content is sent as `template`, with a
matching `templateData` object. The file is not read automatically at runtime.
To generate `templates/template.min.html.example`, run
`yarn run minify:html -- templates/template.html.example templates/template.min.html.example`.
`yarn run check:html-template` verifies that the minified version is synchronized with its source
and is included in `yarn run check`.

For `text/html`, FMail HTML-escapes only the substituted values; it does not
sanitize the template. Supply a template you trust, validate URL values such as
`{{link}}` (for example, require HTTPS), and do not place variables in scripts,
CSS, or event handlers and assume they are safe. For `text/plain`, values are
inserted literally.

## Local development

Prerequisites:

- mise.
- Node.js 24.24.0 and Yarn 4.19.0 (installed by mise).
- Wrangler (installed by pinned dependencies).
- A Cloudflare account with D1 and Email Service, when applicable.
- AWS SES credentials with least-privilege permissions, only for controlled-environment testing.

Commands:

```sh
mise trust
mise install
mise run install
mise run db-migrate-local
mise run check
mise run dev
```

- `mise run install` runs `yarn install --immutable` with the lockfile.
- Copy `wrangler.jsonc.example` to `wrangler.jsonc` before running Wrangler. The real file is gitignored and holds environment-specific resource IDs.
- `mise run db-migrate-local` applies the migration to local D1.
- `mise run check` runs typecheck, lint, format check, and tests.
- `mise run dev` starts the local Worker.
- For local variables, create `.dev.vars` from [`.env.example`](.env.example). `.dev.vars` is gitignored.
- For local staging HTTP, create `.dev.vars.staging`, run `mise run db-migrate-staging-local` and `mise run dev-staging`, then send a request without an Access JWT. Cloud staging still requires Access; see [`docs/deployment.md`](docs/deployment.md#local-http-against-staging).

Tests run offline with local D1, fake providers, and a fake MX resolver. No default test calls AWS, Cloudflare, or external DNS. The GitLab CI `verify` job runs `yarn install --immutable` and `yarn run check`; the `bundle` job adds a credential-free `wrangler deploy --dry-run` for both profiles.

## Configuration

Environment variables are documented in [`.env.example`](.env.example) and full metadata in [`docs/configuration.md`](docs/configuration.md). Each environment's values belong in Cloudflare, and secrets must use `wrangler secret put --env <staging|production>`.

| Variable                       | Purpose                                          |
| ------------------------------ | ------------------------------------------------ |
| `EMAIL_PROVIDER_ORDER`         | Provider chain order.                            |
| `AWS_SES_ENABLED`              | Enables AWS SES.                                 |
| `CLOUDFLARE_EMAIL_ENABLED`     | Enables Cloudflare Email Service.                |
| `AWS_QUOTA_WEIGHT`             | AWS quota weight.                                |
| `CLOUDFLARE_QUOTA_WEIGHT`      | Cloudflare quota weight.                         |
| `MONTHLY_EMAIL_LIMIT`          | Global monthly successful-send limit.            |
| `MONTHLY_EMAIL_WARN_THRESHOLD` | Quota warning threshold.                         |
| `MAX_MESSAGE_BYTES`            | Decoded message size limit.                      |
| `RETENTION_MONTHS`             | D1 metadata retention.                           |
| `AWS_SES_REGION`               | Environment-configurable AWS SES region.         |
| `ALLOWED_RECIPIENTS`           | Optional recipient allowlist; empty disables it. |
| `HTTP_API_ENABLED`             | Enables HTTP; requires Access when enabled.      |
| `ENVIRONMENT`                  | `local`, `staging`, or `production`.             |
| `LOCAL_HTTP_AUTH_BYPASS`       | Local-only HTTP bypass; rejected elsewhere.      |
| `CLOUDFLARE_ACCOUNT_ID`        | Account used for Cloudflare suppression lookups. |

Secrets/sensitive configuration: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` (optional), `ADDRESS_HASH_KEY`, `ALLOWED_SENDERS`, `AWS_SES_CONFIGURATION_SET` (optional), `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCESS_AUDIENCE`, and `CLOUDFLARE_ACCESS_ISSUER`.

## Deploy

1. Create the separate D1 databases and sending identities; follow the [deployment recipe](docs/deployment.md).
2. Copy `wrangler.jsonc.example` to `wrangler.jsonc` (it is gitignored), then replace the D1 IDs and environment values.
3. Set each environment's secrets with `wrangler secret put --env <staging|production>`.
4. Apply migrations: `mise run db-migrate-staging` and `mise run db-migrate-production` (includes the stored-template table).
5. Validate builds: `mise run dry-run-staging` and `mise run dry-run-production`.
6. Publish staging first: `mise run deploy-staging`, or run the manual `deploy:staging` job in GitLab.
7. Verify a controlled send, then publish production: `mise run deploy-production`, or run the manual `deploy:production` job.
8. Verify Access, D1, quota, providers, and `UNKNOWN` results.

The GitLab deploy jobs are manual and branch-scoped: `deploy:staging` runs from `staging`, and `deploy:production` runs from `main`. They are serialized per environment, read the real Wrangler config from protected File-type variables, and never run migrations; see [`docs/operations.md`](docs/operations.md#gitlab-release-pipeline) for the branch flow, variables, environment protection, and preflight checks.

## Version control

The project uses GitLab as the source of truth and GitHub as a mirror, with `origin` configured to push to both. The current implementation must be reviewed and integrated through the GitLab Flow; there is no automatic deployment, and production deploys require a manual job plus environment approval.

## Documentation

- [Project plan](docs/project-plan.md)
- [Deployment and setup recipe](docs/deployment.md)
- [Manual cloud resource setup guide](docs/manual-cloud-setup.md)
- [Configuration metadata](docs/configuration.md)
- [Diagrams](docs/diagrams/README.md)
- [Architecture](docs/architecture.md)
- [API contract](docs/api-contract.md)
- [RPC contract](docs/rpc-contract.md)
- [D1 schema plan](docs/schema-plan.md)
- [Data and privacy](docs/data-and-privacy.md)
- [Operations](docs/operations.md)
- [ADR 0001: provider chain](docs/adr/0001-provider-chain.md)
- [HTTP OpenAPI contract](openapi.yaml)

## Current limitations

- The production Worker is deployed, but production sending is not yet validated by a controlled send or released after security and privacy reviews.
- No post-send bounce ingestion; validation is pre-send only.
- No attachment malware scanning.
- Messages between 10 MB and 20 MB may not be accepted by AWS SES.
- The SES sandbox restricts recipients and volume; production requires identity verification and production access.
- Cloudflare Email Service requires a configured sending domain and may restrict recipients by plan.
- `UNKNOWN` requires manual reconciliation and is never retried automatically.
- Production HTTP remains disabled by default; staging is RPC-only until HTTP is explicitly enabled behind Access.
- Stored templates have no management API or UI; administrators edit the D1 table directly.
- Backup, provider retention, and privacy review still need to be completed.
