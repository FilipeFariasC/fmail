# Data and privacy

## Status

Implementation follows this inventory: address HMACs, plaintext domains, source identity HMAC, metadata-only D1 records, and six-month retention. This is not a legal opinion or a completed DPIA; privacy review is still required before production.

## Data inventory

| Data                                    | Source                                                              | Where it exists                                 | Retained in D1                    |
| --------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------- |
| Sender address                          | RPC/HTTP request                                                    | Request memory, provider payload, optional logs | HMAC only                         |
| Recipient address                       | RPC/HTTP request                                                    | Request memory, provider payload, optional logs | HMAC only                         |
| Sender/recipient domain                 | Derived from address                                                | Request memory, provider payload                | Plaintext normalized domain       |
| Display name                            | Request                                                             | Request memory, provider payload                | No                                |
| Subject                                 | Request                                                             | Request memory, provider payload                | No                                |
| Body content                            | Request                                                             | Request memory, provider payload                | No                                |
| Inline template literal                 | Request                                                             | Request memory                                  | No                                |
| Stored template source                  | Administrator (D1)                                                  | D1, request memory                              | Yes, admin-managed                |
| Template data (context values)          | Request                                                             | Request memory                                  | No                                |
| Rendered body                           | Derived from template and data                                      | Request memory, provider payload                | No                                |
| Attachment bytes and filename           | Request                                                             | Request memory, provider payload                | No                                |
| Idempotency key                         | Request                                                             | Request memory                                  | HMAC only                         |
| HTTP user identity                      | Cloudflare Access JWT `sub` (local dev uses a fixed local identity) | Request memory                                  | HMAC only                         |
| Provider and status                     | Provider response                                                   | Request memory                                  | Yes                               |
| Provider message ID                     | Provider response                                                   | Request memory                                  | Yes, when returned                |
| Bounded provider error code             | Provider response                                                   | Request memory                                  | Yes                               |
| Request/trace identifiers               | Infrastructure                                                      | Logs/traces                                     | Opaque only                       |
| IP address, user agent, Access metadata | Cloudflare                                                          | Cloudflare logs                                 | Not intentionally stored by FMail |

Data subjects may include senders, recipients, and individuals mentioned in message content or attachments. Message content is arbitrary and may contain special-category, financial, children’s, credential, or other high-risk data.

## Minimization

- Keep staging and production D1 databases, sender identities, and secrets separate.
- Never copy production personal data into staging or tests.
- Store hashes and domains instead of plaintext addresses.
- Store opaque IDs instead of caller-supplied identifiers where possible.
- Never store caller message content, caller template data, rendered bodies, subjects, attachments, or raw provider payloads.
- Stored template source is the only persisted template content; keep it admin-managed, access-controlled, and free of caller data. Do not embed personal data in template source; if unavoidable, treat the table as personal-data storage with an explicit retention/deletion plan.
- Never log addresses, content, inline or stored templates, template data, rendered bodies, tokens, or provider response bodies.
- Store only bounded error codes, not provider messages that may echo input.
- Keep `source_identity_hmac` null for RPC and present for HTTP.
- Do not add analytics fields merely because they are available.

HMAC-SHA-256 with a secret key makes address lookup pseudonymous, not anonymous. The key must be treated as a secret and rotated only with a rehash/migration plan.

## Retention

- D1 metadata retention: **six months** from `created_at`.
- Daily cleanup deletes expired `send_requests`; attempts cascade.
- `stored_templates` has no automatic retention: an administrator must update
  or delete obsolete templates. Deleting a template makes `templateId` lookups
  return `TEMPLATE_NOT_FOUND`; existing send records are unaffected.
- Logs and traces must have a documented retention period no longer than necessary.
- Provider-side retention, backups, and Cloudflare/AWS logs are separate and must be verified with each processor.
- Deletion must cover the D1 record and any derived exports or support copies.

## Purpose and lawful basis

Required decisions before production:

1. Is FMail used only for transactional messages, or also for marketing?
2. Who is the controller for sender, recipient, and content data?
3. What is the lawful basis for each purpose?
4. Is consent required, and how is it recorded and withdrawn?
5. How is sender authorization established?
6. Is the service single-tenant or multi-tenant?

Marketing use may require consent, unsubscribe handling, and additional abuse controls that are not in scope for this version.

## Processors and transfers

Potential processors and subprocessors:

- Cloudflare: Workers, D1, Email Service, Access, logs, and DNS.
- AWS: SES in the configured region.
- Cloudflare Access identity provider.
- DNS-over-HTTPS resolver used for MX checks.
- Any support, observability, or backup provider added later.

Before production, record:

- controller/processor roles;
- contract and DPA status;
- processing regions and transfer mechanisms;
- subprocessors and change-notification terms;
- breach notification and deletion obligations;
- retention and backup behavior.

The selected AWS region is environment-configurable and must be documented per environment. Changing it changes the transfer analysis.

## Data-subject rights

Design requirements:

- Authorized lookup by opaque send ID.
- Deletion of D1 metadata and provider attempts.
- Propagation of deletion requests to processors where applicable.
- Handling of suppression-list entries separately from message records.
- Identity verification before fulfilling a request.
- Documented response timeline and owner.

Because recipients may not have accounts, the request process must not depend on recipient login.

## Logging and telemetry

Allowed:

- opaque request ID;
- source kind;
- broker;
- status;
- duration;
- quota period and allocation counters;
- bounded error code;
- Cloudflare Ray ID where operationally necessary.

Forbidden:

- addresses, display names, subjects, bodies, inline or stored templates, template data, rendered output, attachments;
- Access JWTs, cookies, authorization headers;
- AWS credentials or signatures;
- raw provider responses;
- full request/response dumps.

Redaction tests must prove these fields never appear in application logs or stored errors.

### AWS-side SES event logs

CloudWatch event destinations for an SES configuration set publish aggregate metrics only, dimensioned by configuration set (never by recipient). EventBridge event records and any CloudWatch Logs target are a separate AWS processor surface outside FMail's application logs:

- SES event payloads can contain recipient and sender addresses (`detail.mail.destination`, `detail.mail.source`).
- Use an EventBridge input transformer to omit addresses before storing events, or treat the log group as personal-data storage with restricted access, documented retention, and deletion.
- FMail's own logs remain redacted as above; enabling SES event publishing does not change FMail's logging behavior.

## Testing

- Use synthetic addresses, content, and attachments only.
- Do not use production data in local or CI environments.
- Test that D1 contains no raw address, subject, caller body, caller template data, attachment, or provider payload; stored template source is the documented exception.
- Test retention cleanup and cascade deletion.
- Test HMAC stability for the same key and difference across keys.
- Test that logs exclude sensitive fields.
- Test idempotency and timeout behavior to prevent duplicate disclosure.

## High-risk triggers

A DPIA or equivalent review is likely required if FMail:

- processes special-category or children’s data at scale;
- is used for marketing or profiling;
- transfers data outside the approved jurisdiction;
- adds attachment scanning or content inspection;
- adds multi-tenant administration;
- retains data longer than six months;
- introduces new tracking or analytics.

## Open privacy decisions

1. Purpose and lawful basis.
2. Controller/processor model.
3. AWS region and transfer mechanism.
4. D1 backup retention and deletion.
5. DSR owner and process.
6. Whether plaintext domains are acceptable in D1.
7. Whether suppression-list entries are personal data requiring a separate retention rule.
8. Whether attachment malware scanning is required.
9. Whether HTTP users are employees, customers, or both.
10. Whether any content is used for analytics or model training. The default answer is no.
