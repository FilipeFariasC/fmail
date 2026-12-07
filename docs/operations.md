# FMail operations

## Scope

Runbook for configuration, provider enablement, quota handling, unknown reconciliation, retention, secrets, deployment, and rollback. The Worker, migration, and offline checks are implemented; no production deployment has been performed. See [`deployment.md`](deployment.md) for the short AWS/Cloudflare recipe, [`manual-cloud-setup.md`](manual-cloud-setup.md) for the detailed manual setup guide, and [`diagrams/README.md`](diagrams/README.md) for the flow, ER, and sequence diagrams.

## Environment profiles

| Profile    | Wrangler           | D1                 | Send binding                 | Quota |
| ---------- | ------------------ | ------------------ | ---------------------------- | ----- |
| Local      | top-level          | `fmail` local      | local `EMAIL`                | 300   |
| Staging    | `--env staging`    | `fmail-staging`    | destination `qa@example.net` | 20    |
| Production | `--env production` | `fmail-production` | production sender            | 300   |

Resources, secrets, sender identities, API tokens, and quotas are independent per profile.

## Configuration

### Non-secret variables

| Variable                       | Default           | Notes                                              |
| ------------------------------ | ----------------- | -------------------------------------------------- |
| `EMAIL_PROVIDER_ORDER`         | `aws,cloudflare`  | Filtered to active providers.                      |
| `AWS_SES_ENABLED`              | `true`            | Must be `true` or `false`.                         |
| `CLOUDFLARE_EMAIL_ENABLED`     | `false`           | Keep false in initial production.                  |
| `AWS_QUOTA_WEIGHT`             | `2`               | Positive integer.                                  |
| `CLOUDFLARE_QUOTA_WEIGHT`      | `1`               | Positive integer.                                  |
| `MONTHLY_EMAIL_LIMIT`          | `300`             | Positive integer.                                  |
| `MONTHLY_EMAIL_WARN_THRESHOLD` | `270`             | Must be below the global limit.                    |
| `MAX_MESSAGE_BYTES`            | `20000000`        | 20 MB decoded total.                               |
| `RETENTION_MONTHS`             | `6`               | Must be 6 for the approved retention.              |
| `AWS_SES_REGION`               | environment value | Example only: `us-east-1`.                         |
| `AWS_SES_CONFIGURATION_SET`    | empty             | Optional SES configuration set, per environment.   |
| `ALLOWED_SENDERS`              | environment value | Comma-separated verified senders.                  |
| `ALLOWED_RECIPIENTS`           | empty             | Optional recipient allowlist; set for staging.     |
| `HTTP_API_ENABLED`             | `false`           | Must be exactly `true` to enable HTTP.             |
| `CLOUDFLARE_ACCOUNT_ID`        | environment value | Required when Cloudflare Email Service is enabled. |

### Secrets

Set the same keys separately for staging and production with `wrangler secret put`:

```sh
wrangler secret put --env staging AWS_ACCESS_KEY_ID
wrangler secret put --env staging AWS_SECRET_ACCESS_KEY
wrangler secret put --env staging AWS_SESSION_TOKEN          # optional, temporary credentials
wrangler secret put --env staging ADDRESS_HASH_KEY
wrangler secret put --env staging CLOUDFLARE_ACCOUNT_ID      # required when Cloudflare is enabled
wrangler secret put --env staging CLOUDFLARE_API_TOKEN       # required when Cloudflare is enabled
wrangler secret put --env staging CLOUDFLARE_ACCESS_AUDIENCE
wrangler secret put --env staging CLOUDFLARE_ACCESS_ISSUER
```

Repeat with `--env production` for production. Never reuse staging secrets in production. The Cloudflare API token needs at least the **Email Sending Read** permission for suppression lookups. The AWS principal needs only the SES send and suppression-read actions required for the configured region; validate the exact IAM actions against the SES v2 API before production.

Never place these values in `wrangler.jsonc`, D1, source, logs, or `.env` committed to Git. `.env.example` contains placeholders only.

## Startup validation

The Worker must reject invalid configuration before handling sends:

- at least one provider is enabled and valid;
- provider order contains only known providers;
- weights are positive integers;
- global limit is positive;
- warning threshold is below the global limit;
- maximum message size is positive and at most 20 MB;
- retention is exactly six months;
- AWS region is non-empty when AWS is enabled;
- `ALLOWED_SENDERS` is non-empty;
- `ALLOWED_RECIPIENTS`, when set, contains valid addresses;
- HTTP is disabled unless Access configuration is present.

Invalid configuration fails closed. It must not silently disable validation.

## Provider enablement

### AWS first, Cloudflare disabled

```text
EMAIL_PROVIDER_ORDER=aws,cloudflare
AWS_SES_ENABLED=true
CLOUDFLARE_EMAIL_ENABLED=false
```

AWS receives the full environment allocation: 300 in production and 20 in staging. Verify SES identity/domain, region, suppression-read permission, and whether the account is still in the sandbox before production. Create the environment's SES configuration set and set `AWS_SES_CONFIGURATION_SET`; see [`deployment.md`](deployment.md).

### Add Cloudflare fallback

1. Verify the Cloudflare sending domain and the environment's `send_email` binding.
2. Verify the binding restrictions: staging destination `qa@example.net`; production sender allowlist.
3. Set `CLOUDFLARE_EMAIL_ENABLED=true`.
4. Keep weights at `2:1` unless a different allocation is approved.
5. Deploy to non-production and run a synthetic send.
6. Monitor provider errors and duplicate signals before production.

### Disable a provider

Set its enable flag to `false` and redeploy. In-flight `UNKNOWN` records remain held until reconciled. Disabling a provider is the first mitigation for provider-specific incidents.

## Quota operations

### Allocation

With both providers active and weights `2:1`, production limits are:

```text
AWS: 200
Cloudflare: 100
Global: 300
```

Staging uses the same weights with a global limit of 20. Each environment has independent D1 quota accounting. Only `SENT` counts as successful usage. `PENDING` and `UNKNOWN` hold capacity. `FAILED` and `ERROR` release it.

### Warning threshold

Alert when successful sends plus held reservations reach 270 in production or 18 in staging for the UTC month. Do not wait until the hard limit to investigate.

### Exhaustion

- The API returns `QUOTA_EXHAUSTED`.
- No provider is called.
- Do not increase the limit without approval and a cost check.
- Do not reset D1 rows to bypass the limit.

### Reconciliation of `UNKNOWN`

1. Find `status = 'UNKNOWN'` records for the month.
2. Check the provider console or message ID to determine acceptance.
3. If accepted, mark `SENT` and keep `CONSUMED`.
4. If rejected, mark `FAILED` and set `RELEASED`.
5. Never resend automatically from a reconciliation job.
6. Record the operator and reason in an audit channel outside the message payload.

### Reconciliation of stale `PENDING`

A Worker crash after reservation but before an outcome can leave a `PENDING`/`HELD` row. Treat it like an ambiguous result:

1. Find `PENDING` rows older than the expected provider timeout.
2. Check the provider and attempt record.
3. Mark `SENT`/`CONSUMED` only when acceptance is proven; otherwise mark `FAILED`/`RELEASED`.
4. Never retry the same idempotency key automatically.

## Suppression handling

- A recipient on a known suppression list is rejected before sending.
- A suppression lookup failure produces status `ERROR` with `SUPPRESSION_LOOKUP_ERROR`.
- Do not treat lookup failure as “not suppressed.”
- Fix the lookup dependency, then retry with a new idempotency key.
- Never remove a suppression entry merely to make a send succeed.

## Retention

- `expires_at` is six months after creation.
- The daily Cron Trigger deletes expired rows.
- Verify the job’s affected-row count (including cascaded attempts) and D1 error rate.
- Confirm `provider_attempts` rows are removed by cascade.
- Backups and provider logs require separate retention verification.

## Secret rotation

1. Create the new credential with least privilege.
2. Add it as a new Worker secret version.
3. Deploy to non-production and verify a synthetic send.
4. Deploy to production.
5. Revoke the old credential.
6. Check for authentication errors and unexpected provider activity.

For `ADDRESS_HASH_KEY`, rotation is a data migration: existing HMACs cannot be matched without rehashing from source data that FMail does not store. Treat this key as long-lived and document the consequence.

## Observability and alerts

Alert on:

- `UNKNOWN` results;
- `ERROR` results caused by suppression lookup failure;
- `QUOTA_EXHAUSTED`;
- quota warning threshold;
- provider error rate;
- Access authentication failures;
- D1 errors;
- retention job failure;
- unexpected 5xx rate.

Dashboards must use aggregate counts only. Do not add address, subject, content, or attachment dimensions.

## Deployment

1. Run `mise run check`.
2. Apply the staging migration before deploying staging:
   ```sh
   mise run db-migrate-staging
   ```
3. Validate staging bindings:
   ```sh
   mise run dry-run-staging
   ```
4. Deploy staging:
   ```sh
   mise run deploy-staging
   ```
5. Verify configuration, Access, staging D1, the `qa@example.net` recipient restriction, and a controlled send.
6. Apply the production migration, validate, and deploy:
   ```sh
   mise run db-migrate-production
   mise run dry-run-production
   mise run deploy-production
   ```
7. Verify quota, provider, and error signals.

The GitLab `verify` job runs `npm ci` and `npm run check`. No deployment has been performed.

## Rollback

- Worker rollback: redeploy the previous version.
- Provider rollback: disable the provider through environment configuration.
- Schema rollback: apply a compensating migration; do not edit applied migrations.
- Data rollback: restore only from a verified backup with approval.
- After rollback, verify that no duplicate sends or quota anomalies occurred.

## Incident checklist

1. Identify the affected provider and environment.
2. Check `UNKNOWN` and `ERROR` counts.
3. Check quota capacity and held reservations.
4. Disable the failing provider if needed.
5. Preserve opaque IDs and timestamps; do not export message content.
6. Rotate credentials if exposure is suspected.
7. Notify the owner and follow the privacy incident process.
8. Record the root cause and corrective action.

## Local development

```sh
mise trust
mise install
mise run install
mise run db-migrate-local
mise run check
mise run dev
```

`mise run install` uses the committed lockfile. Create `.dev.vars` from `.env.example` for local secrets; never commit it. Tests must use local D1 and fakes, never staging or production credentials or real recipient addresses. The CI `verify` job runs the same `npm run check`.

## Git workflow

GitLab is the primary remote and GitHub is the mirror; `origin` pushes to both. Integrate changes through the GitLab Flow and run `mise run check` before proposing a merge. Do not force-push or overwrite remote work.

## Current state

The Worker, D1 migration, offline tests, mise tasks, staging/production profiles, and documentation are implemented. No Cloudflare or AWS resource has been created or changed, and no production deployment has occurred.
