# Send sequence

Rendered: [send-sequence.svg](send-sequence.svg) · [send-sequence.png](send-sequence.png)

Sequence for a new request with AWS first, Cloudflare fallback on definite rejection, and no fallback on ambiguous acceptance.

```mermaid
sequenceDiagram
    autonumber
    actor C as Caller
    participant W as FMail Worker
    participant D as D1
    participant M as MX resolver
    participant S as AWS SES
    participant F as Cloudflare Email

    C->>W: sendEmail(request) or HTTP multipart
    Note over W: HTTP requests validate Cloudflare Access<br/>and hash the user subject
    W->>W: normalize, validate, HMAC, request hash
    W->>D: find by idempotency key HMAC

    alt existing record
        D-->>W: existing record
        W-->>C: existing result (duplicate=true)
    else new request
        W->>M: resolve recipient MX
        M-->>W: MX present
        W->>S: check suppression
        S-->>W: clear
        opt Cloudflare active
            W->>F: check suppression
            F-->>W: clear
        end
        W->>D: atomic reserve capacity

        alt no capacity
            D-->>W: no row
            W-->>C: ERROR QUOTA_EXHAUSTED
        else reserved for AWS
            D-->>W: PENDING / HELD
            W->>S: send raw MIME

            alt AWS accepted
                S-->>W: MessageId
                W->>D: mark SENT / CONSUMED
                W-->>C: SENT (aws-ses)
            else AWS definite rejection
                S-->>W: 4xx
                W->>D: attempt REJECTED
                W->>D: switch quota broker

                alt switch accepted
                    D-->>W: PENDING / HELD
                    W->>F: send structured email

                    alt Cloudflare accepted
                        F-->>W: MessageId
                        W->>D: mark SENT / CONSUMED
                        W-->>C: SENT (cloudflare-email)
                    else Cloudflare ambiguous
                        F-->>W: timeout / 5xx
                        W->>D: mark UNKNOWN / HELD
                        W-->>C: UNKNOWN
                    end
                else no fallback capacity
                    D-->>W: no row
                    W->>D: mark FAILED / RELEASED
                    W-->>C: FAILED
                end
            else AWS ambiguous
                S-->>W: timeout / 5xx
                W->>D: mark UNKNOWN / HELD
                W-->>C: UNKNOWN
            end
        end
    end
```

## Rules

- A duplicate idempotency key never invokes a provider.
- A suppression lookup failure returns `ERROR` and does not invoke a provider.
- A definite rejection may continue to the next active provider, subject to that provider's remaining quota.
- A timeout or 5xx is ambiguous; the send becomes `UNKNOWN`, holds capacity, and is not retried automatically.
- If the Worker crashes after reservation but before an outcome, the row remains `PENDING` and must be reconciled manually.
