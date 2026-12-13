# FMail configuration metadata

Reference for every Wrangler variable, Worker secret, binding, and Worker
metadata value FMail uses. This is the single source of truth for configuration
metadata; deployment procedures stay in [`deployment.md`](deployment.md),
operations in [`operations.md`](operations.md), and manual cloud setup in
[`manual-cloud-setup.md`](manual-cloud-setup.md).

## Sources and precedence

| Source                                                      | Holds                                                                 | Committed                           |
| ----------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------- |
| `wrangler.jsonc`                                            | Real non-secret config, D1 database IDs, bindings, cron               | No — gitignored; holds resource IDs |
| `wrangler.jsonc.example`                                    | Same shape with placeholder IDs                                       | Yes                                 |
| Worker secrets                                              | Credentials, hash key, sender allowlist, config-set and Access values | No — set with `wrangler secret put` |
| `.dev.vars` / `.env` (and `.dev.vars.<env>` / `.env.<env>`) | Local development values only                                         | No — never commit                   |

Rules:

- Wrangler environment vars and secrets are non-inheritable: each environment
  declares its own.
- Secrets are write-only. Cloudflare never returns their values, so a rename or
  redeploy cannot copy them; they must be re-entered from your secret manager.
- Never commit real sender addresses, SES configuration-set names, credentials,
  or cloud IDs. Examples in docs use placeholders only.

## Worker and binding metadata

Worker names use Wrangler's automatic `<top-level-name>-<environment>` rule:
the top-level name is `fmail` and the `staging`/`production` sections carry no
`name`, so they deploy as `fmail-staging` and `fmail-production`.

| Name                           | Kind               | Required                         | Purpose                                                        | Rename continuity                                                                                                                    |
| ------------------------------ | ------------------ | -------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `name`                         | Worker config      | Always                           | Worker identity (`fmail`, `fmail-staging`, `fmail-production`) | Changing it creates a new Worker; history and secrets are not transferred                                                            |
| `main`                         | Worker config      | Always                           | Entrypoint `src/index.ts`                                      | Unchanged by rename                                                                                                                  |
| `compatibility_date`           | Worker config      | Always                           | Runtime compatibility pin (`2026-12-06`)                       | Unchanged by rename                                                                                                                  |
| `compatibility_flags`          | Worker config      | Always                           | `nodejs_compat`                                                | Unchanged by rename                                                                                                                  |
| `observability.enabled`        | Worker config      | Always                           | Worker logs and metrics                                        | New Worker starts its own history                                                                                                    |
| `workers_dev` / `preview_urls` | Worker config      | Always                           | Both `false`; no public URL                                    | Unchanged by rename                                                                                                                  |
| `upload_source_maps`           | Worker config      | Always                           | Upload source maps                                             | Unchanged by rename                                                                                                                  |
| `triggers.crons`               | Cron trigger       | Always                           | `0 3 * * *` daily retention cleanup                            | Recreated on the new Worker; the old Worker keeps its trigger until deleted                                                          |
| `DB`                           | D1 binding         | Always                           | Metadata, idempotency, quota, retention                        | Same database ID per environment; Worker rename does not change D1; schema migrations still apply; D1 is not deleted with the Worker |
| `EMAIL`                        | Send Email binding | When Cloudflare Email is enabled | Cloudflare sending binding                                     | Declared per environment; no sender or destination restriction                                                                       |
| `services`                     | Service bindings   | None                             | No consumers currently bind to these Workers                   | No consumer migration needed                                                                                                         |

### Environment matrix

| Profile    | Wrangler           | Worker             | D1                 | `ENVIRONMENT`        | Quota / warn | HTTP                         |
| ---------- | ------------------ | ------------------ | ------------------ | -------------------- | ------------ | ---------------------------- |
| Local      | top-level          | `fmail`            | `fmail` (local)    | `local` (dev script) | 300 / 270    | disabled                     |
| Staging    | `--env staging`    | `fmail-staging`    | `fmail-staging`    | `staging`            | 20 / 18      | disabled (local dev: bypass) |
| Production | `--env production` | `fmail-production` | `fmail-production` | `production`         | 300 / 270    | disabled                     |

Resources, secrets, sender identities, API tokens, and quotas are independent
per profile. Never reuse staging secrets in production.

## D1 migrations

Schema changes are applied per environment, separately from Worker deploys and
renames. The migrations create send/attempt metadata plus the admin-managed
`stored_templates` table. `mise run db-migrate-staging` and
`mise run db-migrate-production` target the remote D1 databases with the
matching Wrangler environment;
`mise run db-migrate-local` and `mise run db-migrate-staging-local` target local
D1. Confirm the database name in the output and verify applied migrations with:

```sh
wrangler d1 migrations list fmail-staging --remote --env staging
wrangler d1 migrations list fmail-production --remote --env production
```

## Non-secret variables

Defined per environment in `wrangler.jsonc` (`vars`). Validation lives in
`src/config.ts`; invalid values fail closed with `CONFIGURATION_ERROR`.

| Variable                       | Required                           | Default          | Purpose and constraints                                                                                                               |
| ------------------------------ | ---------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `ENVIRONMENT`                  | To select a non-production profile | `production`     | `local`, `staging`, or `production`; missing means deployed. Gates the local HTTP bypass                                              |
| `EMAIL_PROVIDER_ORDER`         | No                                 | `aws,cloudflare` | Ordered, unique known providers; every enabled provider must appear                                                                   |
| `AWS_SES_ENABLED`              | No                                 | `true`           | Exactly `true` or `false`; at least one provider must stay enabled                                                                    |
| `CLOUDFLARE_EMAIL_ENABLED`     | No                                 | `false`          | Exactly `true` or `false`; requires the `EMAIL` binding plus Cloudflare credentials                                                   |
| `AWS_QUOTA_WEIGHT`             | No                                 | `2`              | Positive integer; allocation weight among enabled providers                                                                           |
| `CLOUDFLARE_QUOTA_WEIGHT`      | No                                 | `1`              | Positive integer                                                                                                                      |
| `MONTHLY_EMAIL_LIMIT`          | No                                 | `300`            | Positive integer; staging `20`, production `300`                                                                                      |
| `MONTHLY_EMAIL_WARN_THRESHOLD` | No                                 | 90% of limit     | Positive integer, below `MONTHLY_EMAIL_LIMIT`; staging `18`, production `270`                                                         |
| `MAX_MESSAGE_BYTES`            | No                                 | `20000000`       | Positive integer, maximum 20 MB; decoded total including attachment                                                                   |
| `RETENTION_MONTHS`             | No                                 | `6`              | Must be exactly `6`                                                                                                                   |
| `AWS_SES_REGION`               | When AWS is enabled                | none             | Non-empty SES region, for example `us-east-1`                                                                                         |
| `ALLOWED_RECIPIENTS`           | No                                 | empty            | Comma-separated valid addresses; empty disables the recipient allowlist. May contain personal data — do not commit or log real values |
| `HTTP_API_ENABLED`             | No                                 | `false`          | Exactly `true` or `false`; enabling requires Access issuer/audience unless the local bypass is active                                 |
| `LOCAL_HTTP_AUTH_BYPASS`       | No                                 | `false`          | Only valid with `ENVIRONMENT=local` and HTTP enabled; never deploy it                                                                 |

## Secrets

Set per environment with `wrangler secret put --env <environment> <NAME>`.
Local development reads `.dev.vars` or `.env` instead. Runtime parsing lives in
`src/config.ts` and `src/env.ts`.

| Secret                       | Required                                      | Purpose                                                                                | Rename / rotation                                                                                                                                                                           |
| ---------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADDRESS_HASH_KEY`           | Always                                        | HMAC for addresses, idempotency keys, and HTTP source identity; at least 32 characters | **Must be the exact same value as the old Worker per environment.** Changing it breaks lookups of existing D1 HMACs and can allow duplicate sends. Rotate only with a rehash/migration plan |
| `ALLOWED_SENDERS`            | Always                                        | Comma-separated verified sender addresses; at least one valid address                  | Preserve logical values on rename; contains personal data — never log or commit                                                                                                             |
| `AWS_ACCESS_KEY_ID`          | When AWS is enabled                           | SES credential                                                                         | May rotate during migration if the replacement is valid before deploy; least privilege                                                                                                      |
| `AWS_SECRET_ACCESS_KEY`      | When AWS is enabled                           | SES credential                                                                         | Rotate together with the access key ID; never log                                                                                                                                           |
| `AWS_SESSION_TOKEN`          | No                                            | Temporary AWS session credential                                                       | Only for short-lived credentials; must be fresh at deploy                                                                                                                                   |
| `AWS_SES_CONFIGURATION_SET`  | No                                            | SES configuration-set name for event destinations                                      | Preserve if used; never log                                                                                                                                                                 |
| `CLOUDFLARE_ACCOUNT_ID`      | When Cloudflare Email is enabled              | Cloudflare account identifier                                                          | Preserve; set as a Worker secret by project convention                                                                                                                                      |
| `CLOUDFLARE_API_TOKEN`       | When Cloudflare Email is enabled              | Cloudflare API credential; needs at least Email Sending Read for suppression lookups   | May rotate during migration; least privilege; never log                                                                                                                                     |
| `CLOUDFLARE_ACCESS_ISSUER`   | When HTTP is enabled without the local bypass | Cloudflare Access issuer URL; trailing slashes are normalized                          | Preserve                                                                                                                                                                                    |
| `CLOUDFLARE_ACCESS_AUDIENCE` | When HTTP is enabled without the local bypass | Cloudflare Access application audience                                                 | Preserve                                                                                                                                                                                    |

## Rename-critical checklist

Renaming a Worker in config creates a new Worker on deploy. Before deleting
the old Worker:

- [ ] New Worker is deployed and visible in `wrangler deployments list`.
- [ ] Every secret name from the old Worker exists on the new Worker:
      `wrangler secret list --name <worker> --format pretty` (names only).
- [ ] `ADDRESS_HASH_KEY` is byte-identical to the old Worker's value.
- [ ] Provider credentials are valid in the target environment.
- [ ] No Service Binding consumers point at the old name (abort if they do).
- [ ] Delete by positional old name (`wrangler delete <old-name>`), never with
      `--env` after the rename — that would select the new Worker.

Non-secret values that must be preserved across a rename: quotas,
warn thresholds, provider order and weights, enablement flags, region,
retention, message-size limit, HTTP flags, and allowlists. D1 database IDs do
not change and D1 data is not deleted with a Worker.

## Startup validation

Invalid configuration fails closed before any send is attempted:

- at least one enabled provider, known and unique order, positive weights;
- positive global limit and warn threshold below it;
- message size positive and at most 20 MB; retention exactly 6 months;
- non-empty AWS region when AWS is enabled; required credentials present;
- `ALLOWED_SENDERS` non-empty with valid addresses;
- `ENVIRONMENT` is `local`, `staging`, or `production`;
- HTTP disabled unless Access configuration is present;
- local HTTP bypass only with `ENVIRONMENT=local` and HTTP enabled.

See [`operations.md`](operations.md) for the full startup-validation list and
[`deployment.md`](deployment.md) for deploy and rollback procedures.
