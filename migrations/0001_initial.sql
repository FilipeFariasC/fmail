CREATE TABLE send_requests (
  send_id TEXT PRIMARY KEY,
  idempotency_key_hmac TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('internal', 'http')),
  source_identity_hmac TEXT,
  sender_address_hmac TEXT NOT NULL,
  sender_domain TEXT NOT NULL,
  recipient_address_hmac TEXT NOT NULL,
  recipient_domain TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('text/plain', 'text/html')),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'SENT', 'FAILED', 'UNKNOWN', 'ERROR')),
  broker TEXT CHECK (broker IN ('aws-ses', 'cloudflare-email')),
  provider_message_id TEXT,
  error_code TEXT,
  quota_period TEXT NOT NULL,
  quota_broker TEXT CHECK (quota_broker IN ('aws-ses', 'cloudflare-email')),
  reservation_state TEXT NOT NULL CHECK (reservation_state IN ('HELD', 'CONSUMED', 'RELEASED')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  CHECK (source_kind = 'internal' OR source_identity_hmac IS NOT NULL),
  CHECK (status <> 'SENT' OR broker IS NOT NULL),
  CHECK (reservation_state <> 'CONSUMED' OR status = 'SENT'),
  CHECK (status = 'ERROR' OR quota_broker IS NOT NULL)
);

CREATE INDEX idx_send_requests_quota
  ON send_requests (quota_period, reservation_state, quota_broker);

CREATE INDEX idx_send_requests_status
  ON send_requests (status, created_at);

CREATE INDEX idx_send_requests_retention
  ON send_requests (expires_at);

CREATE TABLE provider_attempts (
  attempt_id TEXT PRIMARY KEY,
  send_id TEXT NOT NULL REFERENCES send_requests(send_id) ON DELETE CASCADE,
  broker TEXT NOT NULL CHECK (broker IN ('aws-ses', 'cloudflare-email')),
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  status TEXT NOT NULL CHECK (status IN ('ACCEPTED', 'REJECTED', 'AMBIGUOUS')),
  error_code TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  UNIQUE (send_id, attempt_number)
);

CREATE INDEX idx_provider_attempts_send
  ON provider_attempts (send_id, attempt_number);
