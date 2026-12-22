# FMail manual cloud setup guide

## Purpose

This guide walks through creating and configuring FMail's Cloudflare and AWS resources manually. It is written for the account owner and does not create, change, or deploy anything by itself.

Use it together with [`deployment.md`](deployment.md) and [`configuration.md`](configuration.md). The deployment document is the short operational recipe; the configuration document is the variable/secret metadata reference; this guide is the detailed manual checklist.

## Environment model

| Profile    | Worker             | D1                 | Sender                   | Test/recipient policy             | Quota | HTTP                         |
| ---------- | ------------------ | ------------------ | ------------------------ | --------------------------------- | ----- | ---------------------------- |
| Local      | `fmail`            | local `fmail`      | local placeholder        | local `ALLOWED_RECIPIENTS`        | 300   | disabled                     |
| Staging    | `fmail-staging`    | `fmail-staging`    | `ALLOWED_SENDERS` secret | no allowlist; any valid recipient | 20    | disabled (local dev: bypass) |
| Production | `fmail-production` | `fmail-production` | `ALLOWED_SENDERS` secret | normal recipients                 | 300   | disabled                     |

Replace every `example.com` value with your real domain and addresses. Each profile must have its own D1 database, sender identity, credentials, API token, and SES configuration set. Copy `wrangler.jsonc.example` to `wrangler.jsonc` before any Wrangler command; the real file is gitignored and holds your resource IDs.

## 1. Prepare accounts and tools

1. Install or verify mise:

   ```sh
   mise --version
   ```

2. Authenticate Wrangler to the Cloudflare account that owns the Worker and D1 resources:

   ```sh
   wrangler login
   wrangler whoami
   ```

3. Install or verify `cloudflared` for testing the cloud Access path:

   ```sh
   cloudflared --version
   ```

4. Configure an AWS CLI profile for staging and another for production. Using separate AWS accounts is strongly preferred.

   ```sh
   aws configure --profile fmail-staging
   aws configure --profile fmail-production
   aws sts get-caller-identity --profile fmail-staging
   aws sts get-caller-identity --profile fmail-production
   ```

5. Confirm the sending domains and DNS access. You will add Cloudflare Email Sending records and AWS SES DKIM records for the same domain.

6. Obtain the Cloudflare account ID from the dashboard or `wrangler whoami`. Do not commit it as a secret.

## 2. Create Cloudflare D1 databases

Create one database per cloud environment:

```sh
wrangler d1 create fmail-staging
wrangler d1 create fmail-production
```

Each command prints a database ID. Replace the corresponding placeholder in your local `wrangler.jsonc`:

- staging `d1_databases[0].database_id`
- production `d1_databases[0].database_id`

Do not point staging and production at the same database. Do not reuse the local `fmail` database for cloud environments.

## 3. Configure Cloudflare Email Sending

For each environment:

1. Open **Compute → Email Service → Email Sending** in the Cloudflare dashboard.
2. Add and onboard the sending domain.
3. Add the DNS records Cloudflare provides for the domain.
4. Wait until the domain status is active.
5. Leave the environment's `send_email` binding unrestricted; the Worker enforces the sender allowlist from the `ALLOWED_SENDERS` secret.

Both profiles use the same unrestricted binding:

```jsonc
"send_email": [
  {
    "name": "EMAIL"
  }
]
```

Staging also has no application-level recipient allowlist: `ALLOWED_RECIPIENTS` is empty and the binding has no destination restriction, so any valid recipient is accepted subject to the 20-send quota.

Keep `CLOUDFLARE_EMAIL_ENABLED=false` in both environments until the domain and binding are verified. Enabling Cloudflare requires a per-environment Cloudflare API token for suppression lookups.

## 4. Configure Cloudflare Access for HTTP

HTTP is disabled in both cloud profiles by default. Staging is reached through a Service Binding; enable HTTP only when it is needed, and then set `HTTP_API_ENABLED=true` for that environment.

1. Open **Zero Trust → Access → Applications**.
2. Create a dedicated self-hosted application for the environment.
3. Add a policy that allows only the intended users or service tokens.
4. Record the application audience (AUD) tag.
5. Record the team domain issuer, for example `https://your-team.cloudflareaccess.com`.
6. Set `CLOUDFLARE_ACCESS_AUDIENCE` and `CLOUDFLARE_ACCESS_ISSUER` as Worker secrets for that environment.

The Worker validates the JWT signature, issuer, audience, and expiry. Do not enable HTTP without Access. Deployed profiles always validate Access because `ENVIRONMENT` is `staging` or `production`; local `mise run dev-staging` uses an explicit local-only bypass. See [`deployment.md`](deployment.md#local-http-against-staging).

## 5. Create Cloudflare API tokens

Create one token per environment for suppression lookups:

1. Open **My Profile → API Tokens → Create Token**.
2. Grant the **Email Sending Read** permission.
3. Scope the token to the correct account.
4. Store the token as `CLOUDFLARE_API_TOKEN` in that environment's Worker secrets.
5. Set `CLOUDFLARE_ACCOUNT_ID` in the same environment.

The token is used only for the suppression-list query. It is not stored in D1 or logs.

## 6. Configure AWS SES identities

Run these steps once per environment and region. The examples use `us-east-1`; change the region consistently.

### Domain identity

```sh
aws sesv2 create-email-identity \
  --email-identity example.com \
  --region us-east-1 \
  --profile fmail-staging
```

Read the returned DKIM tokens and add the corresponding CNAME records:

```sh
aws sesv2 get-email-identity \
  --email-identity example.com \
  --region us-east-1 \
  --profile fmail-staging
```

For each DKIM token, create a CNAME from `<token>._domainkey.example.com` to `<token>.dkim.amazonses.com`. Wait for SES to report the identity as verified.

### Address identity

If you prefer a single address instead of a domain, create an email-address identity and complete the verification link:

```sh
aws sesv2 create-email-identity \
  --email-identity staging@example.com \
  --region us-east-1 \
  --profile fmail-staging
```

### Sandbox and production access

Check whether the account is in the SES sandbox:

```sh
aws sesv2 get-account \
  --region us-east-1 \
  --profile fmail-staging
```

In the sandbox, only verified recipients can receive mail and the daily volume is restricted. Verify the recipients you intend to use for staging, or request production access before production use.

### Suppression list

Confirm the account-level suppression list is enabled. FMail checks known suppressions before sending and fails closed if the lookup fails.

## 7. Create one SES configuration set per environment

The names below are examples; use your own per-environment names.

```sh
aws sesv2 create-configuration-set \
  --configuration-set-name email-service-staging \
  --region us-east-1 \
  --profile fmail-staging

aws sesv2 create-configuration-set \
  --configuration-set-name email-service-production \
  --region us-east-1 \
  --profile fmail-production
```

The configuration set must exist in the same region as the verified SES identity. Set `AWS_SES_CONFIGURATION_SET` as a Worker secret in the matching environment to the name you created. If you do not want a configuration set, omit the secret.

### Optional event destinations

Event publishing is optional and AWS-side only: FMail does not consume these events in this version. Two complementary destinations cover the failure events **hard bounces**, **complaints**, **delivery delays**, **rejects**, and **rendering failures**:

- **CloudWatch** publishes aggregated **metrics**, which drive alarms.
- **EventBridge** carries detailed **event records**, which can be written to **CloudWatch Logs** for analytics with Logs Insights.

Use separate destinations, log groups, and metric dimensions per environment. Do not mix staging and production events. Replace `ACCOUNT_ID`, the configuration-set name, and the profile with your values.

#### CloudWatch metrics destination

SES publishes the metrics `Bounce`, `Complaint`, `DeliveryDelay`, `Reject`, and `RenderingFailure` under the `AWS/SES` namespace. `Bounce` covers hard bounces; soft bounces appear only after SES stops retrying. `RenderingFailure` applies to SES-templated email, and FMail renders templates itself, so it normally stays zero. `Reject` is an SES virus/policy rejection, not an FMail validation error.

```sh
aws sesv2 create-configuration-set-event-destination \
  --configuration-set-name email-service-staging \
  --event-destination-name fmail-cloudwatch \
  --event-destination '{
    "Enabled": true,
    "MatchingEventTypes": ["BOUNCE", "COMPLAINT", "DELIVERY_DELAY", "REJECT", "RENDERING_FAILURE"],
    "CloudWatchDestination": {
      "DimensionConfigurations": [
        {
          "DimensionName": "ses:configuration-set",
          "DimensionValueSource": "MESSAGE_TAG",
          "DefaultDimensionValue": "email-service-staging"
        }
      ]
    }
  }' \
  --region us-east-1 \
  --profile fmail-staging
```

Each unique combination of event type, dimension name, and dimension value is a separate billable CloudWatch detailed metric, so keep dimensions low-cardinality. Never use a recipient address as a dimension.

#### EventBridge destination

```sh
aws sesv2 create-configuration-set-event-destination \
  --configuration-set-name email-service-staging \
  --event-destination-name fmail-events \
  --event-destination '{
    "Enabled": true,
    "MatchingEventTypes": ["BOUNCE", "COMPLAINT", "DELIVERY_DELAY", "REJECT", "RENDERING_FAILURE"],
    "EventBridgeDestination": {
      "EventBusArn": "arn:aws:events:us-east-1:ACCOUNT_ID:event-bus/default"
    }
  }' \
  --region us-east-1 \
  --profile fmail-staging
```

EventBridge delivers SES events to the default bus with `source` = `aws.ses` and these `detail-type` values: `Email Bounced`, `Email Complaint Received`, `Email Delivery Delayed`, `Email Rejected`, and `Email Rendering Failed`. Delivery is best-effort and may be out of order.

#### CloudWatch Logs target for analytics

Create a log group with a bounded retention period, allow EventBridge to write to it, and add the rule and target:

```sh
aws logs create-log-group --log-group-name /fmail/staging/ses-events --region us-east-1 --profile fmail-staging
aws logs put-retention-policy --log-group-name /fmail/staging/ses-events --retention-in-days 30 --region us-east-1 --profile fmail-staging

aws logs put-resource-policy \
  --policy-name fmail-staging-ses-events \
  --policy-document '{
    "Version": "2012-10-17",
    "Statement": [{
      "Effect": "Allow",
      "Principal": { "Service": "events.amazonaws.com" },
      "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:us-east-1:ACCOUNT_ID:log-group:/fmail/staging/ses-events:*"
    }]
  }' \
  --region us-east-1 \
  --profile fmail-staging

aws events put-rule \
  --name fmail-staging-ses-failures \
  --event-pattern '{
    "source": ["aws.ses"],
    "detail-type": ["Email Bounced", "Email Complaint Received", "Email Delivery Delayed", "Email Rejected", "Email Rendering Failed"]
  }' \
  --region us-east-1 \
  --profile fmail-staging

aws events put-targets \
  --rule fmail-staging-ses-failures \
  --targets '[{
    "Id": "ses-events-to-cloudwatch-logs",
    "Arn": "arn:aws:logs:us-east-1:ACCOUNT_ID:log-group:/fmail/staging/ses-events"
  }]' \
  --region us-east-1 \
  --profile fmail-staging
```

SES event payloads include recipient addresses under `detail.mail.destination`. To keep addresses out of stored logs, add an `InputTransformer` to the target that emits only fields such as `detail-type`, `detail.mail.messageId`, `detail.mail.timestamp`, `detail.bounce.bounceType`, and `detail.deliveryDelay.delayType`. Otherwise treat the log group as personal-data storage: restrict access, set retention, and document deletion.

Example Logs Insights queries:

```sql
-- Counts by SES event type
fields @timestamp, `detail-type`
| stats count() as events by `detail-type`
| sort events desc

-- Hard bounces by subtype
fields @timestamp, detail.bounce.bounceType, detail.bounce.bounceSubType
| filter `detail-type` = "Email Bounced"
| stats count() as bounces by detail.bounce.bounceType, detail.bounce.bounceSubType

-- Delivery delays by type
fields @timestamp, detail.deliveryDelay.delayType
| filter `detail-type` = "Email Delivery Delayed"
| stats count() as delays by detail.deliveryDelay.delayType

-- Rejects, complaints, and rendering failures
fields @timestamp, `detail-type`
| filter `detail-type` in ["Email Rejected", "Email Complaint Received", "Email Rendering Failed"]
| stats count() as events by `detail-type`
```

## 8. Create least-privilege AWS credentials

Create a policy that allows only SES send and suppression lookup. Validate the exact IAM actions against the SES v2 API and your identity scope before production.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["ses:SendEmail", "ses:GetSuppressedDestination"],
      "Resource": "*"
    }
  ]
}
```

Create a dedicated IAM user per environment:

```sh
aws iam create-user --user-name fmail-staging-ses --profile fmail-staging
aws iam put-user-policy \
  --user-name fmail-staging-ses \
  --policy-name fmail-staging-ses-send \
  --policy-document file:///secure/path/fmail-ses-policy.json \
  --profile fmail-staging
aws iam create-access-key \
  --user-name fmail-staging-ses \
  --profile fmail-staging
```

Store the access key and secret only in Worker secrets. Never commit them or place them in `wrangler.jsonc`, D1, source, logs, or `.env` files. `wrangler.jsonc` is gitignored and must not contain provider credentials. Rotate them regularly.

If your deployment process supports temporary credentials, set `AWS_SESSION_TOKEN` alongside the access key and secret.

## 9. Set Worker secrets per environment

Run these separately for staging and production. Use different values for every profile.

```sh
wrangler secret put --env staging AWS_ACCESS_KEY_ID
wrangler secret put --env staging AWS_SECRET_ACCESS_KEY
wrangler secret put --env staging AWS_SESSION_TOKEN          # optional
wrangler secret put --env staging ADDRESS_HASH_KEY
wrangler secret put --env staging ALLOWED_SENDERS
wrangler secret put --env staging AWS_SES_CONFIGURATION_SET # optional
wrangler secret put --env staging CLOUDFLARE_ACCOUNT_ID      # when Cloudflare is enabled
wrangler secret put --env staging CLOUDFLARE_API_TOKEN       # when Cloudflare is enabled
```

When HTTP is enabled for staging, also set the Access secrets:

```sh
wrangler secret put --env staging CLOUDFLARE_ACCESS_AUDIENCE
wrangler secret put --env staging CLOUDFLARE_ACCESS_ISSUER
```

Repeat the same commands with `--env production` and production values. Set the production Access secrets only when HTTP is enabled there. Verify:

```sh
wrangler secret list --env staging
wrangler secret list --env production
```

`ADDRESS_HASH_KEY` must be at least 32 characters. Use a different key per environment. Rotating it breaks lookups of existing address HMACs.

## 10. Apply D1 migrations

Apply the migration before deploying code that depends on it:

```sh
mise run db-migrate-local
mise run db-migrate-staging
mise run db-migrate-production
```

Verify the database names in the command output. Each command targets a separate
D1 database through its Wrangler environment: the remote staging and production
tasks pass `--env staging` and `--env production`, while the two `*-local` tasks
target local D1. Confirm applied migrations with:

```sh
wrangler d1 migrations list fmail-staging --remote --env staging
wrangler d1 migrations list fmail-production --remote --env production
```

Back up production before destructive schema changes.

Both migrations also create `stored_templates`, the admin-managed Liquid
template table. There is no public CRUD API; create or update rows with D1
access. Example:

```sh
wrangler d1 execute fmail-staging --remote --env staging --command \
  "INSERT INTO stored_templates (template_id, content, content_type, created_at, updated_at) VALUES ('welcome', '<p>Hello {{ name }}</p>', 'text/html', datetime('now'), datetime('now'));"
```

Use `--env production` and `fmail-production` for production. Stored templates
support Liquid conditionals, loops, and statements with nested JSON data; the
`raw`, include/layout/partial, and date/random constructs are rejected and HTML
output is escaped.

## 11. Dry-run and deploy

Validate staging first:

```sh
mise run dry-run-staging
mise run deploy-staging
```

The dry-run output must show:

- `env.DB` as `fmail-staging`;
- an unrestricted `env.EMAIL` binding;
- `ENVIRONMENT=staging`;
- `AWS_SES_ENABLED=true`;
- `CLOUDFLARE_EMAIL_ENABLED=false`;
- `HTTP_API_ENABLED=false`;
- `MONTHLY_EMAIL_LIMIT=20`;
- `AWS_SES_REGION=us-east-1`.

`ALLOWED_SENDERS`, `AWS_SES_CONFIGURATION_SET`, and provider credentials are secrets and do not appear in the dry-run output; confirm them with `wrangler secret list --env staging`.

Then validate production:

```sh
mise run dry-run-production
mise run deploy-production
```

Production must show `env.DB` as `fmail-production`, `ENVIRONMENT=production`, an unrestricted `env.EMAIL` binding, `HTTP_API_ENABLED=false`, and `MONTHLY_EMAIL_LIMIT=300`.

Do not deploy production before staging verification.

## 12. Smoke-test staging

Send a controlled message through the Service Binding from an authorized caller Worker. Staging HTTP is disabled, so a cloud request to `/send` returns `404`; local `mise run dev-staging` enables HTTP with a local-only bypass. See [`deployment.md`](deployment.md#local-http-against-staging).

Check D1 metadata:

```sh
wrangler d1 execute fmail-staging \
  --remote \
  --command "SELECT status, broker, source_kind, reservation_state, created_at FROM send_requests ORDER BY created_at DESC LIMIT 5;"
```

Expected behavior:

- a successful send records `SENT`, `CONSUMED`, and the broker;
- a sender outside `ALLOWED_SENDERS` returns `SENDER_NOT_ALLOWED`;
- a suppression lookup failure returns `ERROR`;
- a provider timeout becomes `UNKNOWN` and does not fall back;
- the same idempotency key does not send twice.

Review logs for opaque request IDs only:

```sh
wrangler tail --env staging
```

## 13. Enable Cloudflare fallback only after validation

Keep `CLOUDFLARE_EMAIL_ENABLED=false` until:

- the Cloudflare sending domain is active;
- the `send_email` binding is correct;
- the suppression API token is configured;
- staging has passed a controlled send.

Then set `CLOUDFLARE_EMAIL_ENABLED=true` in staging, validate, and only later consider production. The provider order remains AWS first, Cloudflare second.

## 14. Rollback and cleanup

- Revert the Worker to the previous version if error rates rise.
- Disable the failing provider through environment configuration.
- Apply a compensating migration; never edit an applied migration.
- Restore D1 only from a verified backup with approval.
- Do not delete a D1 database or Worker until you have exported the data you need and confirmed the environment is unused.
- Never force-push or rewrite shared Git history.

## 15. Troubleshooting

| Symptom                                              | Likely cause                                | Action                                                                      |
| ---------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------- |
| `E_SENDER_DOMAIN_NOT_AVAILABLE`                      | Cloudflare sending domain not onboarded     | Complete Email Sending domain setup.                                        |
| `E_SENDER_NOT_VERIFIED`                              | Sender not in `ALLOWED_SENDERS` or identity | Update the `ALLOWED_SENDERS` secret or verify the identity.                 |
| SES `MessageRejected` or `MailFromDomainNotVerified` | SES identity or MAIL FROM domain incomplete | Verify the identity/DKIM records and region.                                |
| `ConfigurationSetDoesNotExist`                       | Wrong name or region                        | Create the set in the same region and update `AWS_SES_CONFIGURATION_SET`.   |
| `SUPPRESSION_LOOKUP_ERROR`                           | Missing SES permission or Cloudflare token  | Check IAM `ses:GetSuppressedDestination` and Cloudflare Email Sending Read. |
| `RECIPIENT_NOT_ALLOWED`                              | `ALLOWED_RECIPIENTS` is set                 | Send to an allowlisted recipient or leave `ALLOWED_RECIPIENTS` empty.       |
| `QUOTA_EXHAUSTED`                                    | Environment monthly limit reached           | Check `send_requests` capacity; do not bypass D1.                           |
| HTTP 404                                             | `HTTP_API_ENABLED=false`                    | Expected in cloud staging and production.                                   |
| HTTP 401                                             | Missing/invalid Access JWT                  | Check Access audience, issuer, and token when HTTP is enabled.              |
| Retention not running                                | Cron or config error                        | Check Wrangler triggers and Worker logs.                                    |

## Final checklist

Status (2026-12-13): staging and production Workers and D1 migrations are
deployed. The items below for controlled-send verification, production
sign-off, and security/privacy reviews remain open.

- [ ] Separate D1 IDs for staging and production.
- [ ] Separate sender identities and verified domains.
- [ ] Separate SES configuration sets and regions.
- [ ] Separate AWS IAM credentials and Cloudflare API tokens.
- [ ] Separate `ADDRESS_HASH_KEY` values.
- [ ] `ALLOWED_SENDERS` secret set per environment.
- [ ] Cloudflare Email Sending disabled until validated.
- [ ] Staging HTTP disabled; Access secrets configured only if HTTP is enabled.
- [ ] Local `mise run dev-staging` HTTP request verified without Access.
- [ ] Cloud staging `/send` returns `404` while HTTP is disabled.
- [ ] Migrations applied to each D1 database.
- [ ] Dry-run output reviewed for each environment.
- [ ] Staging controlled send verified.
- [ ] Production deployed only after staging sign-off.
- [ ] Security and privacy reviews completed.
