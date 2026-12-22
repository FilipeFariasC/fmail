# FMail deployment and environment setup

## Scope

This is a deployment recipe for infrastructure that **you** create and own. The repository does not create Cloudflare or AWS resources, and no production deployment is automated. For variable and secret metadata, see [`configuration.md`](configuration.md). For the detailed click-by-click and CLI manual, see [`manual-cloud-setup.md`](manual-cloud-setup.md).

Each profile must have its own Worker environment, D1 database, sender identity, credentials, API tokens, and quota. Nothing is shared between staging and production.

## Environment matrix

| Profile    | Wrangler target    | Worker             | D1                 | Send binding            | Providers                                | Quota | HTTP                         |
| ---------- | ------------------ | ------------------ | ------------------ | ----------------------- | ---------------------------------------- | ----- | ---------------------------- |
| Local      | top-level config   | `fmail`            | `fmail` (local)    | local `EMAIL`           | local/fake                               | 300   | disabled                     |
| Staging    | `--env staging`    | `fmail-staging`    | `fmail-staging`    | `EMAIL`, no restriction | AWS first; Cloudflare disabled initially | 20    | disabled (local dev: bypass) |
| Production | `--env production` | `fmail-production` | `fmail-production` | `EMAIL`, no restriction | AWS first; Cloudflare disabled initially | 300   | disabled                     |

Copy `wrangler.jsonc.example` to `wrangler.jsonc` before running Wrangler; the real file is gitignored and holds your resource IDs. Replace the D1 `database_id` placeholders with your resource IDs. `ALLOWED_SENDERS` and `AWS_SES_CONFIGURATION_SET` are Worker secrets, not vars, so the real sender and configuration-set names never enter `wrangler.jsonc`. `send_email` bindings are not inherited by Wrangler environments, so each profile declares its own; the binding carries no sender or destination restriction and application-level checks enforce the sender allowlist.

## Isolation rules

- Separate D1 database per profile.
- Separate sender identity and sending-domain onboarding per profile.
- Separate AWS credentials and SES region per profile.
- Separate Cloudflare API token per profile.
- Separate `ADDRESS_HASH_KEY` per profile.
- Separate Cloudflare Access application per profile when HTTP is enabled.
- Separate quota accounting because each profile has its own D1.
- No shared secrets, databases, or provider identities across environments.

## Prerequisites

- mise with the pinned Node.js and Yarn toolchain.
- A Cloudflare account with Workers, D1, and Email Sending access.
- An AWS account with SES access in the selected region.
- Verified sending domains for each provider.
- Cloudflare API token with **Email Sending Read** for suppression lookups.
- Cloudflare Access application only when HTTP is enabled for an environment.
- `cloudflared` for testing an enabled Access path locally.
- The repository checked out with `main` as the base.

## 1. Create Cloudflare D1 databases

Create one database per environment:

```sh
wrangler d1 create fmail-staging
wrangler d1 create fmail-production
```

Copy each returned database ID into the matching `d1_databases` entry in your local `wrangler.jsonc`. Do not reuse the local `fmail` database for a cloud environment.

## 2. Configure sending identities

For each environment:

1. Onboard the sender domain in Cloudflare Email Sending.
2. Verify the same sender domain or address in AWS SES.
3. Set `ALLOWED_SENDERS` as a Worker secret for the environment (step 5). The application rejects senders outside that list.
4. Leave staging without an application-level recipient allowlist: `ALLOWED_RECIPIENTS` is empty and the `send_email` binding has no destination restriction, so any valid recipient is accepted subject to the 20-send quota.
5. Leave `CLOUDFLARE_EMAIL_ENABLED=false` initially in production.

Both profiles declare an unrestricted binding; sender allowlisting is enforced in the Worker:

```jsonc
"send_email": [
  {
    "name": "EMAIL"
  }
]
```

## 3. Configure Cloudflare Access

Deployed staging and production keep `HTTP_API_ENABLED=false`; staging is reached through a Service Binding. Enable HTTP only when it is needed, and then create a dedicated Access application for that environment and record:

- `CLOUDFLARE_ACCESS_ISSUER` — the team domain, for example `https://your-team.cloudflareaccess.com`.
- `CLOUDFLARE_ACCESS_AUDIENCE` — the application AUD tag.

Set both as environment secrets before deploying with HTTP enabled. The Worker validates the `Cf-Access-Jwt-Assertion` JWT, including issuer, audience, signature, and expiry. If either secret is missing, HTTP requests fail closed with `CONFIGURATION_ERROR`; there is no unauthenticated fallback.

The Access application can protect a hostname that is proxied through Cloudflare and protected by Access even if its origin is not the Worker. That is enough to issue a JWT for testing the deployed auth path; local development uses an explicit bypass instead. See [Local HTTP against staging](#local-http-against-staging).

## 4. Configure AWS SES

For each environment:

1. Select the region used by `AWS_SES_REGION`.
2. Verify the sender identity or domain.
3. Request production access if the account is in the SES sandbox.
4. Confirm the account-level suppression list is enabled.
5. Create a dedicated IAM principal with least privilege.
6. Create an SES configuration set and set `AWS_SES_CONFIGURATION_SET` to its name.

Configuration sets are optional in code, but recommended per environment:

```sh
aws sesv2 create-configuration-set \
  --configuration-set-name email-service-staging \
  --region us-east-1

aws sesv2 create-configuration-set \
  --configuration-set-name email-service-production \
  --region us-east-1
```

The names above are examples; use your own per-environment names. The configuration set must exist in the same region as the verified SES identity. To publish bounce, complaint, delivery-delay, reject, and rendering-failure events, add a CloudWatch event destination for metrics and an EventBridge destination for detailed event logs. FMail does not consume those events in this version; they are for monitoring and future reconciliation. See [`manual-cloud-setup.md`](manual-cloud-setup.md#optional-event-destinations) for the commands and [`operations.md`](operations.md#ses-event-metrics-and-alarms) for alarm guidance.

Set `AWS_SES_CONFIGURATION_SET` as a Worker secret in step 5 to the name you created. If you do not use a configuration set, omit the secret.

A minimal starting policy, to validate against the SES v2 API and your identity scope:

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

Verify the exact actions in the IAM policy simulator before production. Prefer short-lived credentials where your deployment process supports them; the Worker configuration accepts an optional `AWS_SESSION_TOKEN`.

## 5. Set environment secrets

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

```sh
wrangler secret put --env production AWS_ACCESS_KEY_ID
wrangler secret put --env production AWS_SECRET_ACCESS_KEY
wrangler secret put --env production AWS_SESSION_TOKEN       # optional
wrangler secret put --env production ADDRESS_HASH_KEY
wrangler secret put --env production ALLOWED_SENDERS
wrangler secret put --env production AWS_SES_CONFIGURATION_SET # optional
wrangler secret put --env production CLOUDFLARE_ACCOUNT_ID    # when Cloudflare is enabled
wrangler secret put --env production CLOUDFLARE_API_TOKEN     # when Cloudflare is enabled
```

When HTTP is enabled for an environment, also set `CLOUDFLARE_ACCESS_AUDIENCE` and `CLOUDFLARE_ACCESS_ISSUER` for that environment. `ADDRESS_HASH_KEY` must be at least 32 characters. Rotating it breaks lookups of existing address HMACs, so treat it as long-lived and environment-specific.

## 6. Local development

Create `.dev.vars` from `.env.example` and replace every placeholder. Use local D1 and avoid live provider credentials for tests. Copy `wrangler.jsonc.example` to `wrangler.jsonc` once; the real file is gitignored.

```sh
mise trust
mise install
mise run install
cp wrangler.jsonc.example wrangler.jsonc
mise run db-migrate-local
mise run check
mise run dev
```

Local tests use fake providers and a fake MX resolver. No default test calls AWS, Cloudflare, or external DNS.

### Local HTTP against staging

`mise run dev-staging` runs the staging configuration on your machine with local D1 and without Cloudflare Access. It does not call the deployed staging Worker, but it does use the real staging AWS credentials and sender allowlist.

The `dev:staging` script sets `ENVIRONMENT=local`, `LOCAL_HTTP_AUTH_BYPASS=true`, and `HTTP_API_ENABLED=true`. The Worker rejects that bypass unless `ENVIRONMENT=local`, and the deployed staging profile sets `ENVIRONMENT=staging` with HTTP disabled, so cloud staging never accepts unauthenticated HTTP. Never pass the local override values to `wrangler deploy`.

Create `.dev.vars.staging` (gitignored) with the staging values needed for local sends:

```sh
AWS_ACCESS_KEY_ID=replace-me
AWS_SECRET_ACCESS_KEY=replace-me
ADDRESS_HASH_KEY=replace-me-with-at-least-32-characters
ALLOWED_SENDERS=replace-me@example.com
AWS_SES_CONFIGURATION_SET=replace-me
```

For normal local development, do not set the Access secrets in `.dev.vars.staging`; local development does not validate Access.

Apply the migration to the local staging database and start the Worker:

```sh
mise run db-migrate-staging-local
mise run dev-staging
```

Send a multipart request without an Access JWT:

```sh
curl -i -X POST http://127.0.0.1:8787/send \
  -F "idempotencyKey=$(uuidgen)" \
  -F "from=replace-me@example.com" \
  -F "to=recipient@gmail.com" \
  -F "subject=FMail staging test" \
  -F "content=Hello from local staging" \
  -F "contentType=text/plain"
```

A template send replaces `content` with `template` and a JSON-encoded
`templateData` text part. `templateData` is always required with a template.

```sh
curl -i -X POST http://127.0.0.1:8787/send \
  -F "idempotencyKey=$(uuidgen)" \
  -F "from=replace-me@example.com" \
  -F "to=recipient@example.net" \
  -F "subject=FMail template test" \
  -F 'template=Hello {{name}}' \
  -F 'templateData={"name":"Ada"}' \
  -F "contentType=text/plain"
```

To exercise the deployed Access path locally, run `wrangler dev --env staging --var HTTP_API_ENABLED:true` directly instead of `mise run dev-staging`, and provide `CLOUDFLARE_ACCESS_ISSUER` and `CLOUDFLARE_ACCESS_AUDIENCE` in `.dev.vars.staging`. Then obtain a real token with `cloudflared access token --app https://fmail-staging.example.com` and send it in `Cf-Access-Jwt-Assertion`; a missing or invalid token returns `401 ACCESS_UNAUTHORIZED`. Access tokens expire; rerun `cloudflared access token` when needed.

## 7. Apply migrations

Apply the migration before deploying code that depends on it:

```sh
mise run db-migrate-local
mise run db-migrate-staging
mise run db-migrate-production
```

Each command targets a different D1 database through its environment: the
remote staging and production tasks pass `--env staging` and `--env production`
to Wrangler, while the two `*-local` tasks target local D1. Confirm the database
name in the command output. Verify applied migrations with:

```sh
wrangler d1 migrations list fmail-staging --remote --env staging
wrangler d1 migrations list fmail-production --remote --env production
```

Back up production before destructive schema changes.

### Stored templates

Stored templates are administrator-authored Liquid records in D1; there is no
public create/update/delete API. Apply both migrations before deploying code
that accepts `templateId`. Example staging insert:

```sh
wrangler d1 execute fmail-staging --remote --env staging --command \
  "INSERT INTO stored_templates (template_id, content, content_type, created_at, updated_at) VALUES ('welcome', '<p>Hello {{ name }}</p>', 'text/html', datetime('now'), datetime('now'));"
```

Use the production database and `--env production` for production. Supported
Liquid features include conditionals, loops, and statements with nested JSON
data. The `raw` tag/filter, include/layout/partial tags, and date/random filters
are rejected. HTML output is escaped. Update a template by replacing its row;
delete it when obsolete. A missing row returns `TEMPLATE_NOT_FOUND`.

## 8. Dry-run and deploy

Validate staging first:

```sh
mise run dry-run-staging
mise run deploy-staging
```

Check that the dry-run output shows:

- `env.DB` as `fmail-staging`;
- an unrestricted `EMAIL` binding;
- `ENVIRONMENT=staging`;
- `AWS_SES_ENABLED=true`;
- `CLOUDFLARE_EMAIL_ENABLED=false`;
- `HTTP_API_ENABLED=false`;
- `MONTHLY_EMAIL_LIMIT=20`;
- the intended `AWS_SES_REGION`.

`ALLOWED_SENDERS`, `AWS_SES_CONFIGURATION_SET`, and provider credentials are secrets and do not appear in the dry-run output; confirm them with `wrangler secret list --env staging`.

Then validate production:

```sh
mise run dry-run-production
mise run deploy-production
```

Production must show `env.DB` as `fmail-production`, `ENVIRONMENT=production`, `MONTHLY_EMAIL_LIMIT=300`, `HTTP_API_ENABLED=false`, and an unrestricted `EMAIL` binding. Do not deploy production before staging verification.

The GitLab pipeline performs the same dry runs in its `bundle` job and offers manual `deploy:staging` (only from the `staging` branch) and `deploy:production` (only from `main`) jobs. It reads the real Wrangler config from protected File-type variables and refuses to deploy unless the expected environment bindings resolve. See [`operations.md`](operations.md#gitlab-release-pipeline) for the branch flow, variables, protected environments, and gates. The manual recipe above remains the fallback and the authority for migrations, which the pipeline never runs.

## 9. Verification checklist

- Staging has no recipient allowlist or binding destination restriction; any valid recipient is accepted subject to the 20-send quota.
- A sender outside `ALLOWED_SENDERS` returns `SENDER_NOT_ALLOWED` and does not send.
- AWS is attempted first; Cloudflare fallback is skipped while disabled.
- A suppression lookup failure returns `ERROR` and does not send.
- A provider timeout becomes `UNKNOWN` and does not fall back.
- Idempotency prevents duplicate sends.
- A `templateId` used by a caller exists in `stored_templates` with the matching `content_type`; an unknown ID returns `TEMPLATE_NOT_FOUND`.
- Staging quota is 20; production quota is 300.
- D1 records store broker, source, status, HMAC addresses, and domains, but no caller body, subject, or attachment. Stored template source is the documented D1 exception.
- Retention is six months and the Cron Trigger is present.
- Cloud staging HTTP returns `404` while disabled; when enabled behind Access, it returns `401 ACCESS_UNAUTHORIZED` without a valid JWT and accepts a valid JWT. Production HTTP stays disabled.
- Local `mise run dev-staging` accepts HTTP without Access and never uses the local bypass in a deployed profile.
- RPC is reachable only through the allowlisted Service Binding consumers; no public route or unallowlisted Worker can call `sendEmail`.
- Suppression lookups are real outside tests; no fail-open stub is used by the deployed Worker.
- Logs contain no addresses, content, templates, template data, tokens, or raw provider responses.

## 10. Rollback

- Revert the Worker to the previous version.
- Disable the failing provider through environment variables.
- Apply a compensating migration; never edit an applied migration.
- Restore D1 only from a verified backup with approval.
- Do not force-push or rewrite shared Git history.

## Quota note

Each environment has independent D1 quota accounting. Production is limited to 300 successful sends/month; staging is limited to 20. If a single aggregate cap across environments is required, that needs shared quota state, which conflicts with fully isolated environment resources.
