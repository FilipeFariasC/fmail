# FMail operations

## Scope

Runbook for configuration, provider enablement, quota handling, unknown reconciliation, retention, secrets, deployment, and rollback. Commands are documented for the implementation phase; none were executed during scaffolding.

## Configuration

### Non-secret variables

| Variable | Default | Notes |
| --- | --- | --- |
| `EMAIL_PROVIDER_ORDER` | `aws,cloudflare` | Filtered to active providers. |
| `AWS_SES_ENABLED` | `true` | Must be `true` or `false`. |
| `CLOUDFLARE_EMAIL_ENABLED` | `false` | Keep false in initial production. |
| `AWS_QUOTA_WEIGHT` | `2` | Positive integer. |
| `CLOUDFLARE_QUOTA_WEIGHT` | `1` | Positive integer. |
| `MONTHLY_EMAIL_LIMIT` | `300` | Positive integer. |
| `MONTHLY_EMAIL_WARN_THRESHOLD` | `270` | Must be below the global limit. |
| `MAX_MESSAGE_BYTES` | `20000000` | 20 MB decoded total. |
| `RETENTION_MONTHS` | `6` | Must be 6 for the approved retention. |
| `AWS_SES_REGION` | environment value | Example only: `us-east-1`. |
| `ALLOWED_SENDERS` | environment value | Comma-separated verified senders. |
| `HTTP_API_ENABLED` | `false` | Must be exactly `true` to enable HTTP. |

### Secrets

Set with `wrangler secret put`:

```sh
wrangler secret put AWS_ACCESS_KEY_ID
wrangler secret put AWS_SECRET_ACCESS_KEY
wrangler secret put ADDRESS_HASH_KEY
wrangler secret put CLOUDFLARE_ACCESS_AUDIENCE
wrangler secret put CLOUDFLARE_ACCESS_ISSUER
```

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
- HTTP is disabled unless Access configuration is present.

Invalid configuration fails closed. It must not silently disable validation.

## Provider enablement

### AWS first, Cloudflare disabled

```text
EMAIL_PROVIDER_ORDER=aws,cloudflare
AWS_SES_ENABLED=true
CLOUDFLARE_EMAIL_ENABLED=false
```

AWS receives the full 300 allocation.

### Add Cloudflare fallback

1. Verify the Cloudflare sending domain and `send_email` binding.
2. Verify `allowed_sender_addresses` includes the configured senders.
3. Set `CLOUDFLARE_EMAIL_ENABLED=true`.
4. Keep weights at `2:1` unless a different allocation is approved.
5. Deploy to non-production and run a synthetic send.
6. Monitor provider errors and duplicate signals before production.

### Disable a provider

Set its enable flag to `false` and redeploy. In-flight `UNKNOWN` records remain held until reconciled. Disabling a provider is the first mitigation for provider-specific incidents.

## Quota operations

### Allocation

With both providers active and weights `2:1`:

```text
AWS: 200
Cloudflare: 100
Global: 300
```

Only `SENT` counts as successful usage. `PENDING` and `UNKNOWN` hold capacity. `FAILED` and `ERROR` release it.

### Warning threshold

Alert when successful sends plus held reservations reach 270 in the UTC month. Do not wait until 300 to investigate.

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

## Suppression handling

- A recipient on a known suppression list is rejected before sending.
- A suppression lookup failure produces status `ERROR` with `SUPPRESSION_LOOKUP_ERROR`.
- Do not treat lookup failure as “not suppressed.”
- Fix the lookup dependency, then retry with a new idempotency key.
- Never remove a suppression entry merely to make a send succeed.

## Retention

- `expires_at` is six months after creation.
- The daily Cron Trigger deletes expired rows.
- Verify the job’s deleted count and D1 error rate.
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

1. Run type checks, lint, and offline tests.
2. Apply D1 migrations before deploying dependent code.
3. Run `wrangler deploy --dry-run` and review bindings and vars.
4. Deploy to non-production.
5. Verify configuration, Access, D1, and a synthetic send.
6. Promote to production.
7. Verify quota, provider, and error signals.

No deployment was performed during scaffolding.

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

After dependencies are pinned:

```sh
npm install
npm run typecheck
npm test
npm run lint
npm run format
npm run dev
```

Tests must use local D1 and fakes. Do not use production credentials or real recipient addresses.

## Git handoff

The repository is not initialized and no remotes are configured. After the GitLab and GitHub URLs are confirmed:

```sh
sh <git-skill-path>/scripts/git-init-project.sh <target> <gitlab-url> <github-url> main
```

This requires a separate approval gate. Do not overwrite existing remotes. Do not commit or push until explicitly authorized.

## Current state

No application code, migrations, tests, CI/CD, infrastructure, or remotes exist. No cloud or Git mutation has been performed.
