# Entity relationship

Rendered: [entity-relationship.svg](entity-relationship.svg) · [entity-relationship.png](entity-relationship.png)

D1 schema for send metadata and provider attempts. The executable source is [`migrations/0001_initial.sql`](../../migrations/0001_initial.sql).

```mermaid
erDiagram
    SEND_REQUESTS ||--o{ PROVIDER_ATTEMPTS : "has attempts"

    SEND_REQUESTS {
        string send_id PK
        string idempotency_key_hmac UK
        string request_hash
        string source_kind
        string source_identity_hmac
        string sender_address_hmac
        string sender_domain
        string recipient_address_hmac
        string recipient_domain
        string content_type
        string status
        string broker
        string provider_message_id
        string error_code
        string quota_period
        string quota_broker
        string reservation_state
        string created_at
        string updated_at
        string expires_at
    }

    PROVIDER_ATTEMPTS {
        string attempt_id PK
        string send_id FK
        string broker
        int attempt_number
        string status
        string error_code
        string started_at
        string finished_at
    }
```

## Field notes

| Field                                            | Meaning                                                              |
| ------------------------------------------------ | -------------------------------------------------------------------- |
| `send_id`                                        | Opaque application-generated request ID.                             |
| `idempotency_key_hmac`                           | HMAC of the caller-supplied idempotency key; unique.                 |
| `request_hash`                                   | HMAC of the canonical semantic request, including attachment digest. |
| `source_kind`                                    | `internal` for RPC, `http` for Access-authenticated HTTP.            |
| `source_identity_hmac`                           | HMAC of the Access subject; required for HTTP, null for RPC.         |
| `sender_address_hmac` / `recipient_address_hmac` | HMAC address lookup values; no plaintext address columns.            |
| `sender_domain` / `recipient_domain`             | Normalized plaintext domains for operational reporting.              |
| `content_type`                                   | `text/plain` or `text/html`.                                         |
| `status`                                         | `PENDING`, `SENT`, `FAILED`, `UNKNOWN`, or `ERROR`.                  |
| `broker`                                         | Final provider that produced the outcome, when known.                |
| `provider_message_id`                            | Provider acceptance ID, when returned.                               |
| `error_code`                                     | Bounded application/provider error code.                             |
| `quota_period`                                   | UTC month in `YYYY-MM` form.                                         |
| `quota_broker`                                   | Broker allocation used by the reservation.                           |
| `reservation_state`                              | `HELD`, `CONSUMED`, or `RELEASED`.                                   |
| `expires_at`                                     | `created_at + 6 months`, used by the retention job.                  |

## Attempt states

| Attempt status | Meaning                                                                |
| -------------- | ---------------------------------------------------------------------- |
| `ACCEPTED`     | Provider accepted the message.                                         |
| `REJECTED`     | Provider definitely did not accept it; fallback may continue.          |
| `AMBIGUOUS`    | Acceptance is unknown; the chain stops and the send becomes `UNKNOWN`. |

The schema deliberately has no body, subject, attachment, plaintext address, credential, or raw provider response columns.
