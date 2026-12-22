# FMail operations

## Scope

Runbook for configuration, provider enablement, quota handling, unknown reconciliation, retention, secrets, deployment, and rollback. The Worker, migration, and offline checks are implemented; staging and production Workers are deployed, but production sending is not yet validated. Variable and secret metadata live in [`configuration.md`](configuration.md). See [`deployment.md`](deployment.md) for the short AWS/Cloudflare recipe, [`manual-cloud-setup.md`](manual-cloud-setup.md) for the detailed manual setup guide, and [`diagrams/README.md`](diagrams/README.md) for the flow, ER, and sequence diagrams.

## Environment profiles

| Profile    | Wrangler           | D1                 | Send binding   | Quota | HTTP                         |
| ---------- | ------------------ | ------------------ | -------------- | ----- | ---------------------------- |
| Local      | top-level          | `fmail` local      | local `EMAIL`  | 300   | disabled                     |
| Staging    | `--env staging`    | `fmail-staging`    | no restriction | 20    | disabled (local dev: bypass) |
| Production | `--env production` | `fmail-production` | no restriction | 300   | disabled                     |

Resources, secrets, sender identities, API tokens, and quotas are independent per profile.

## Configuration

### Non-secret variables

| Variable                       | Default           | Notes                                                        |
| ------------------------------ | ----------------- | ------------------------------------------------------------ |
| `EMAIL_PROVIDER_ORDER`         | `aws,cloudflare`  | Filtered to active providers.                                |
| `AWS_SES_ENABLED`              | `true`            | Must be `true` or `false`.                                   |
| `CLOUDFLARE_EMAIL_ENABLED`     | `false`           | Keep false in initial production.                            |
| `AWS_QUOTA_WEIGHT`             | `2`               | Positive integer.                                            |
| `CLOUDFLARE_QUOTA_WEIGHT`      | `1`               | Positive integer.                                            |
| `MONTHLY_EMAIL_LIMIT`          | `300`             | Positive integer.                                            |
| `MONTHLY_EMAIL_WARN_THRESHOLD` | `270`             | Must be below the global limit.                              |
| `MAX_MESSAGE_BYTES`            | `20000000`        | 20 MB decoded total.                                         |
| `RETENTION_MONTHS`             | `6`               | Must be 6 for the approved retention.                        |
| `AWS_SES_REGION`               | environment value | Example only: `us-east-1`.                                   |
| `ALLOWED_RECIPIENTS`           | empty             | Optional recipient allowlist; empty disables it.             |
| `HTTP_API_ENABLED`             | `false`           | Must be exactly `true` to enable HTTP; requires Access.      |
| `ENVIRONMENT`                  | `production`      | `local`, `staging`, or `production`; missing means deployed. |
| `LOCAL_HTTP_AUTH_BYPASS`       | `false`           | Only with `ENVIRONMENT=local` and HTTP enabled; dev script.  |
| `CLOUDFLARE_ACCOUNT_ID`        | environment value | Required when Cloudflare Email Service is enabled.           |

### Secrets

Set the same keys separately for staging and production with `wrangler secret put`:

```sh
wrangler secret put --env staging AWS_ACCESS_KEY_ID
wrangler secret put --env staging AWS_SECRET_ACCESS_KEY
wrangler secret put --env staging AWS_SESSION_TOKEN          # optional, temporary credentials
wrangler secret put --env staging ADDRESS_HASH_KEY
wrangler secret put --env staging ALLOWED_SENDERS
wrangler secret put --env staging AWS_SES_CONFIGURATION_SET # optional
wrangler secret put --env staging CLOUDFLARE_ACCOUNT_ID      # when Cloudflare is enabled
wrangler secret put --env staging CLOUDFLARE_API_TOKEN       # when Cloudflare is enabled
```

When HTTP is enabled for an environment, also set `CLOUDFLARE_ACCESS_AUDIENCE` and `CLOUDFLARE_ACCESS_ISSUER` for that environment. Repeat with `--env production` for production, setting the Access secrets only when HTTP is enabled there. Never reuse staging secrets in production. The Cloudflare API token needs at least the **Email Sending Read** permission for suppression lookups. The AWS principal needs only the SES send and suppression-read actions required for the configured region; validate the exact IAM actions against the SES v2 API before production.

Never commit these values or place them in `wrangler.jsonc`, D1, source, logs, or `.env` files. `wrangler.jsonc` is gitignored and holds only non-secret resource IDs and variables; `.env.example` contains placeholders only.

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
- `ENVIRONMENT` is `local`, `staging`, or `production`;
- HTTP is disabled unless Access configuration is present;
- `LOCAL_HTTP_AUTH_BYPASS` is only accepted with `ENVIRONMENT=local` and HTTP enabled.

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
2. Verify the `send_email` binding is the intended one and that the `ALLOWED_SENDERS` secret contains the verified sender.
3. Set `CLOUDFLARE_EMAIL_ENABLED=true`.
4. Keep weights at `2:1` unless a different allocation is approved.
5. Deploy to non-production and run a synthetic send.
6. Monitor provider errors and duplicate signals before production.

### Disable a provider

Set its enable flag to `false` and redeploy. In-flight `UNKNOWN` records remain held until reconciled. Disabling a provider is the first mitigation for provider-specific incidents.

## Provider troubleshooting

### False `UNKNOWN` or HTTP 503 from AWS SES

- Symptom: a send returns `503` with `PROVIDER_UNAVAILABLE`, and D1 shows `UNKNOWN` with `HELD` capacity, even though SES accepted the message.
- Root cause (fixed 2026-12-09): the SES adapter read the response body to log it before parsing the `MessageId`. The second read threw `Body has already been used`, and the provider mapped the non-typed failure to an ambiguous result.
- Fix: the adapter no longer reads response bodies for logging. Diagnostics log only the HTTP status, the bounded SES error code, and the `x-amzn-requestid` header. A 2xx response without a usable message ID is treated as ambiguous rather than a definite rejection, so it cannot trigger fallback delivery.
- Regression coverage: `test/aws-api.test.ts` covers success parsing, provider error codes, missing message IDs, and log redaction; `test/providers.test.ts` covers rejection versus ambiguity mapping.
- Existing affected rows are not rewritten. Reconcile them with [Reconciliation of `UNKNOWN`](#reconciliation-of-unknown).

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

## MX lookup handling

- A recipient domain without an MX record is rejected with `MX_LOOKUP_FAILED` before any provider call.
- Transport, HTTP, and DNS-status failures fail closed with the same code; they are never treated as “no MX” evidence.
- The DoH adapter invokes the Worker's global `fetch` as a free function. Do not pass it around and call it as an object method; that throws `Illegal invocation` in Workers.
- Alert on a sustained rise in `MX_LOOKUP_FAILED`; it can indicate a resolver or network fault rather than invalid recipients.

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
- `ERROR` results caused by MX lookup failure;
- `QUOTA_EXHAUSTED`;
- quota warning threshold;
- provider error rate;
- Access authentication failures;
- D1 errors;
- retention job failure;
- unexpected 5xx rate;
- SES bounce, complaint, delivery-delay, reject, and rendering-failure rates (AWS-side).

Dashboards must use aggregate counts only. Do not add address, subject, content, template, template data, rendered output, or attachment dimensions.

### SES event metrics and alarms

When `AWS_SES_CONFIGURATION_SET` is set and the configuration set has a CloudWatch event destination, SES publishes fine-grained metrics under `AWS/SES`, dimensioned by `ses:configuration-set`. See [`manual-cloud-setup.md`](manual-cloud-setup.md#optional-event-destinations) for the destination setup and the EventBridge-to-CloudWatch-Logs path for detailed event analytics.

| Metric             | SES event         | Meaning                                                                   |
| ------------------ | ----------------- | ------------------------------------------------------------------------- |
| `Bounce`           | Hard bounce       | Recipient server permanently rejected; soft bounces appear after retries  |
| `Complaint`        | Complaint         | Recipient marked the message as spam                                      |
| `DeliveryDelay`    | Delivery delay    | Temporary delivery problem, for example a full mailbox                    |
| `Reject`           | Reject            | SES rejected the message (virus or policy), not an FMail validation error |
| `RenderingFailure` | Rendering failure | SES template rendering failed; normally zero because FMail renders first  |

Example alarm (thresholds are illustrative; tune them per environment):

```sh
aws cloudwatch put-metric-alarm \
  --alarm-name fmail-staging-bounce-count \
  --namespace AWS/SES \
  --metric-name Bounce \
  --dimensions Name=ses:configuration-set,Value=email-service-staging \
  --statistic Sum --period 300 --evaluation-periods 1 \
  --threshold 5 --comparison-operator GreaterThanThreshold \
  --alarm-actions arn:aws:sns:us-east-1:ACCOUNT_ID:fmail-alerts \
  --region us-east-1 \
  --profile fmail-staging
```

Prefer rates (for example `Bounce / Send`) using metric math over raw counts, and keep thresholds low for complaints, which are reputation-sensitive.

These are AWS-side signals. FMail does not consume them in this version; SES suppression-list checks at send time remain the enforcement mechanism. EventBridge event records may contain recipient addresses, so apply the privacy guidance in [`manual-cloud-setup.md`](manual-cloud-setup.md#cloudwatch-logs-target-for-analytics).

## Stored templates

Stored templates are administrator-authored Liquid records in `stored_templates`.
There is no public create/update/delete API; manage them with D1 access. Apply
`0002_stored_templates.sql` before deploying code that accepts `templateId`.

```sh
wrangler d1 execute fmail-staging --remote --env staging --command \
  "SELECT template_id, content_type, updated_at FROM stored_templates ORDER BY template_id;"
```

Use the production database and `--env production` for production. Templates may
use conditionals, loops, and statements with nested JSON data. The `raw`
tag/filter, include/layout/partial tags, and date/random filters are rejected;
HTML output is escaped. Update a row to publish a new version, or delete it to
make future lookups return `TEMPLATE_NOT_FOUND`. A failed lookup or render is
terminal before any provider call and creates no send record. Do not store
caller data or rendered output in `stored_templates`; the table is for curated
template source only. There is no automatic retention deletion for this table.

### Example template and request

[`examples/stored-templates/order-confirmation.sql`](../examples/stored-templates/order-confirmation.sql)
is a ready-to-load template that uses conditionals, `case`, `capture`, loops
with `for`-`else`, nested objects, and arithmetic. Its sample data is in
[`order-confirmation.data.json`](../examples/stored-templates/order-confirmation.data.json),
and [`examples/http/send-order-confirmation.sh`](../examples/http/send-order-confirmation.sh)
sends it as a multipart HTTP request with `templateId` and `templateData`.

```sh
mise run db-migrate-staging-local
wrangler d1 execute fmail-staging --local --env staging \
  --file examples/stored-templates/order-confirmation.sql

# Terminal 1: start the local Worker
mise run dev-staging

# Terminal 2: send the request
FROM=sender@example.com TO=you@example.com \
  bash examples/http/send-order-confirmation.sh
```

Because `strictVariables` is enabled, every key the template references must
exist in the data, even inside `{% if %}` or behind `default`. Send `null`,
`false`, or `[]` for optional values; a missing key returns
`TEMPLATE_VALIDATION_ERROR`. A live send needs a real `TO` mailbox.

## Deployment

Before the first deploy, copy `wrangler.jsonc.example` to `wrangler.jsonc` and fill in the D1 IDs. The real file is gitignored.

1. Run `mise run check`.
2. Apply the staging migration before deploying staging:
   ```sh
   mise run db-migrate-staging
   ```
3. If HTTP is enabled for staging, set the Access secrets:
   ```sh
   wrangler secret put --env staging CLOUDFLARE_ACCESS_ISSUER
   wrangler secret put --env staging CLOUDFLARE_ACCESS_AUDIENCE
   ```
4. Validate staging bindings:
   ```sh
   mise run dry-run-staging
   ```
5. Deploy staging:
   ```sh
   mise run deploy-staging
   ```
6. Verify configuration, staging D1, the `ALLOWED_SENDERS` secret, and a controlled send. Cloud staging HTTP returns `404` while disabled; local `mise run dev-staging` intentionally bypasses Access.
7. Apply the production migration, validate, and deploy:
   ```sh
   mise run db-migrate-production
   mise run dry-run-production
   mise run deploy-production
   ```
8. Verify quota, provider, and error signals.

### GitLab release pipeline

`.gitlab-ci.yml` keeps the `verify` job and adds a build validation stage and two manual deploy jobs.

| Job                 | Source branch | Trigger | What it does                                                                                     |
| ------------------- | ------------- | ------- | ------------------------------------------------------------------------------------------------ |
| `bundle`            | Every branch  | Auto    | Dry-run bundles staging and production from `wrangler.jsonc.example`, stores `dist/` + checksums |
| `deploy:staging`    | `staging`     | Manual  | Re-runs the staging dry run with the real config, then deploys `fmail-staging`                   |
| `deploy:production` | `main`        | Manual  | Re-runs the production dry run with the real config, then deploys `fmail-production`             |

The build job needs no Cloudflare credentials and uploads nothing, so merge requests get the same validation as `main` and `staging`. Deploy jobs run after the test, secret-detection, and build stages, are serialized per environment with `resource_group`, and appear in GitLab Environments. The pipeline never runs D1 migrations; apply them manually first so schema changes stay a separate, reversible action.

Promote changes by merging into `staging`, running `deploy:staging`, verifying the staging environment, then merging `staging` into `main` and running `deploy:production`. Feature branches never deploy.

The real `wrangler.jsonc` stays untracked because it holds the D1 IDs, so each deploy reads a File-type CI/CD variable. Before the first pipeline deploy, add these variables in **Settings > CI/CD > Variables**:

| Variable                     | Type     | Protected | Masked | Value                                                                                       |
| ---------------------------- | -------- | --------- | ------ | ------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`       | Variable | yes       | yes    | Account-owned API token scoped to Workers Scripts:Edit; no permissions the job does not use |
| `CLOUDFLARE_ACCOUNT_ID`      | Variable | yes       | no     | Cloudflare account ID                                                                       |
| `WRANGLER_CONFIG_STAGING`    | File     | yes       | no     | Full `wrangler.jsonc` with the real staging D1 ID                                           |
| `WRANGLER_CONFIG_PRODUCTION` | File     | yes       | no     | Full `wrangler.jsonc` with the real production D1 ID                                        |

The config files contain only non-secret IDs and variables; Worker secrets stay in Cloudflare. The pipeline sets `WRANGLER_SEND_METRICS=false` for every job. Use a dedicated CI token instead of the Worker's `CLOUDFLARE_API_TOKEN` secret: the Worker needs only Email Sending Read for suppression lookups, while deployment needs Workers Scripts:Edit. `CLOUDFLARE_ACCOUNT_ID` is also used as a Worker secret when Cloudflare Email Service is enabled; the CI variable is a separate scope that can hold the same value.

Wrangler only warns and falls back to the top-level profile when `--env` does not match a config block. That fallback would deploy the `fmail` Worker with the local placeholder database, so each deploy job first runs a dry run and refuses to continue unless `env.DB` (`fmail-staging` or `fmail-production`) and `env.EMAIL` resolve. The same check rejects a staging config passed to the production job.

GitLab settings the repository cannot enforce:

1. Create the `staging` branch from `main`. Protect both `staging` and `main` (**Settings > Repository > Protected branches**); protected CI/CD variables are otherwise unavailable to the deploy jobs.
2. Protect the `staging` and `production` environments and, where your GitLab tier supports it, require at least one approval for `production` (**Settings > CI/CD > Protected environments**).
3. Keep **Prevent outdated deployment jobs** enabled so an older pipeline cannot overwrite a newer deployment. This also means re-running an old deploy job is not the primary rollback path.
4. Use a runner with network access to `api.cloudflare.com`; never place credentials on the runner.

Pipeline observability: the `bundle` log lists the resolved bindings, the artifact keeps both bundles and `SHA256SUMS` for one week, GitLab Environments records who deployed which commit, and Wrangler prints the deployed version ID. Post-deploy verification remains the checklist in [`deployment.md`](deployment.md#9-verification-checklist). Staging and production Workers are deployed; no production send has been validated.

## Rollback

- Worker rollback: use `wrangler rollback --env <profile> <version-id> --message "<reason>"`, then verify a controlled send. Re-running an older deploy job may be blocked by **Prevent outdated deployment jobs**.
- Pipeline rollback: the pipeline does not roll back schema or data; it only replaces the Worker script.
- Stored-template rollback: restore the previous row content or delete the row. Existing send records are unaffected; a missing template returns `TEMPLATE_NOT_FOUND`.
- Provider rollback: disable the provider through environment configuration.
- Schema rollback: apply a compensating migration; do not edit applied migrations.
- Data rollback: restore only from a verified backup with approval.
- After rollback, verify that no duplicate sends or quota anomalies occurred.

## Incident checklist

1. Identify the affected provider and environment.
2. Check `UNKNOWN` and `ERROR` counts.
3. Check quota capacity and held reservations.
4. Disable the failing provider if needed.
5. Preserve opaque IDs and timestamps; do not export message content, templates, template data, or rendered output.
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

For local staging HTTP, create `.dev.vars.staging` with `ALLOWED_SENDERS`, run `mise run db-migrate-staging-local` and `mise run dev-staging`, and send a request without an Access JWT. The dev script sets `ENVIRONMENT=local`, `LOCAL_HTTP_AUTH_BYPASS=true`, and `HTTP_API_ENABLED=true`; the bypass is rejected outside local. To test the Access path locally, run `wrangler dev --env staging --var HTTP_API_ENABLED:true` directly and use a real JWT. See [`deployment.md`](deployment.md#local-http-against-staging).

`mise run install` uses the committed lockfile. Create `.dev.vars` from `.env.example` for local secrets; never commit it. Tests must use local D1 and fakes, never staging or production credentials or real recipient addresses. The CI `verify` job runs the same `npm run check`.

## Git workflow

GitLab is the primary remote and GitHub is the mirror; `origin` pushes to both. Integrate changes through the GitLab Flow and run `mise run check` before proposing a merge. Do not force-push or overwrite remote work.

## Current state

The Worker, D1 migration, offline tests, mise tasks, staging/production profiles, and documentation are implemented. Cloudflare D1 databases, Worker secrets, and staging/production Workers are provisioned. Production sending has not been validated.
