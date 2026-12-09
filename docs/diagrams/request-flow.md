# Request flow

Rendered: [request-flow.svg](request-flow.svg) · [request-flow.png](request-flow.png)

End-to-end path from RPC or HTTP ingress to a provider outcome and D1 metadata.

```mermaid
flowchart TD
    RPC[RPC caller] -->|Service Binding| Worker[FMail Worker]
    HTTP[HTTP client] -->|multipart + Cloudflare Access JWT| Worker

    Worker --> Source[Set source kind<br/>internal or http + identity HMAC]
    Source --> Normalize[Parse, normalize, validate, hash]
    Normalize -->|invalid| Error[ERROR]
    Normalize --> Sender{Sender allowed?}
    Sender -->|no| Error
    Sender --> Recipient{Recipient allowlist?}
    Recipient -->|no| Error
    Recipient --> Idem{Idempotency key exists?}
    Idem -->|yes, same request| Existing[Return existing result]
    Idem -->|yes, different request| Conflict[ERROR: IDEMPOTENCY_CONFLICT]
    Idem -->|no| MX{MX found?}
    MX -->|no| Error
    MX --> Suppression{Known suppression?}
    Suppression -->|lookup error| Error
    Suppression -->|suppressed| Error
    Suppression --> Reserve[Atomic D1 quota reservation]
    Reserve -->|no capacity| Quota[ERROR: QUOTA_EXHAUSTED]
    Reserve -->|reserved for AWS| AWS[AWS SES send]
    AWS -->|accepted| Sent[Mark SENT / CONSUMED]
    AWS -->|definite rejection| Cloudflare[Cloudflare Email send]
    AWS -->|ambiguous| Unknown[Mark UNKNOWN / HELD]
    Cloudflare -->|accepted| Sent
    Cloudflare -->|definite rejection| Failed[Mark FAILED / RELEASED]
    Cloudflare -->|ambiguous| Unknown

    Sent --> ReturnSent[Return SENT]
    Unknown --> ReturnUnknown[Return UNKNOWN]
    Failed --> ReturnFailed[Return FAILED]
    Error --> ReturnError[Return ERROR]

    Cron[Cron 03:00 UTC] --> Retention[Delete expired send_requests]
    Retention --> Attempts[Cascade delete provider_attempts]
```

## Invariants

- A successful provider ends the chain; at most one provider accepts a given request.
- A definite rejection may continue to the next active provider.
- An ambiguous timeout stops the chain and is never retried automatically.
- A suppression lookup failure fails closed with `ERROR`.
- The idempotency lookup runs before MX and suppression, so duplicates make no new DNS or suppression calls.
- `PENDING` and `UNKNOWN` hold quota capacity; `FAILED` and pre-send `ERROR` release it.
- Only `SENT` counts as successful quota usage.
- D1 never stores message content, subject, attachment, or plaintext addresses.
- Local `mise run dev-staging` bypasses Access with an explicit `ENVIRONMENT=local` flag; deployed HTTP always follows the Access path.
