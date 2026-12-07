import type {
  Broker,
  ContentType,
  FmailErrorCode,
  ReservationState,
  SendRecord,
  SendStatus,
  SourceKind,
} from "../domain/types";
import type {
  AttemptInput,
  InsertErrorInput,
  InsertErrorResult,
  ReserveInput,
  ReserveResult,
  SendRepository,
  SwitchBrokerInput,
} from "./repository";

interface SendRequestRow {
  send_id: string;
  idempotency_key_hmac: string;
  request_hash: string;
  source_kind: SourceKind;
  source_identity_hmac: string | null;
  sender_address_hmac: string;
  sender_domain: string;
  recipient_address_hmac: string;
  recipient_domain: string;
  content_type: ContentType;
  status: SendStatus;
  broker: Broker | null;
  provider_message_id: string | null;
  error_code: FmailErrorCode | null;
  quota_period: string;
  quota_broker: Broker | null;
  reservation_state: ReservationState;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

const reserveSql = `
  INSERT INTO send_requests (
    send_id, idempotency_key_hmac, request_hash, source_kind, source_identity_hmac,
    sender_address_hmac, sender_domain, recipient_address_hmac, recipient_domain,
    content_type, status, broker, provider_message_id, error_code,
    quota_period, quota_broker, reservation_state, created_at, updated_at, expires_at
  )
  SELECT
    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
    'PENDING', NULL, NULL, NULL,
    ?, ?, 'HELD', ?, ?, ?
  WHERE (
    SELECT COUNT(*) FROM send_requests
    WHERE quota_period = ?
      AND reservation_state IN ('HELD', 'CONSUMED')
      AND status IN ('PENDING', 'SENT', 'UNKNOWN')
  ) < ?
  AND (
    SELECT COUNT(*) FROM send_requests
    WHERE quota_period = ?
      AND quota_broker = ?
      AND reservation_state IN ('HELD', 'CONSUMED')
      AND status IN ('PENDING', 'SENT', 'UNKNOWN')
  ) < ?
  ON CONFLICT(idempotency_key_hmac) DO NOTHING
  RETURNING *
`;

const insertErrorSql = `
  INSERT INTO send_requests (
    send_id, idempotency_key_hmac, request_hash, source_kind, source_identity_hmac,
    sender_address_hmac, sender_domain, recipient_address_hmac, recipient_domain,
    content_type, status, broker, provider_message_id, error_code,
    quota_period, quota_broker, reservation_state, created_at, updated_at, expires_at
  )
  VALUES (
    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
    'ERROR', NULL, NULL, ?,
    ?, NULL, 'RELEASED', ?, ?, ?
  )
  ON CONFLICT(idempotency_key_hmac) DO NOTHING
  RETURNING *
`;

const switchBrokerSql = `
  UPDATE send_requests
  SET quota_broker = ?, updated_at = ?
  WHERE send_id = ?
    AND status = 'PENDING'
    AND reservation_state = 'HELD'
    AND quota_period = ?
    AND quota_broker <> ?
    AND (
      SELECT COUNT(*) FROM send_requests
      WHERE quota_period = ?
        AND quota_broker = ?
        AND reservation_state IN ('HELD', 'CONSUMED')
        AND status IN ('PENDING', 'SENT', 'UNKNOWN')
    ) < ?
  RETURNING *
`;

export class D1SendRepository implements SendRepository {
  constructor(private readonly db: D1Database) {}

  async findByIdempotencyKey(idempotencyKeyHmac: string): Promise<SendRecord | null> {
    const row = await this.db
      .prepare("SELECT * FROM send_requests WHERE idempotency_key_hmac = ?")
      .bind(idempotencyKeyHmac)
      .first<SendRequestRow>();
    return row ? mapRecord(row) : null;
  }

  async reserve(input: ReserveInput): Promise<ReserveResult> {
    const row = await this.db
      .prepare(reserveSql)
      .bind(
        input.sendId,
        input.idempotencyKeyHmac,
        input.requestHash,
        input.sourceKind,
        input.sourceIdentityHmac,
        input.senderAddressHmac,
        input.senderDomain,
        input.recipientAddressHmac,
        input.recipientDomain,
        input.contentType,
        input.quotaPeriod,
        input.quotaBroker,
        input.createdAt,
        input.createdAt,
        input.expiresAt,
        input.quotaPeriod,
        input.globalLimit,
        input.quotaPeriod,
        input.quotaBroker,
        input.brokerLimit,
      )
      .first<SendRequestRow>();

    if (row) {
      return { kind: "reserved", record: mapRecord(row) };
    }

    const existing = await this.findByIdempotencyKey(input.idempotencyKeyHmac);
    if (existing) {
      return { kind: "duplicate", record: existing };
    }

    return { kind: "capacity" };
  }

  async switchBroker(input: SwitchBrokerInput): Promise<SendRecord | null> {
    const row = await this.db
      .prepare(switchBrokerSql)
      .bind(
        input.broker,
        input.updatedAt,
        input.sendId,
        input.quotaPeriod,
        input.broker,
        input.quotaPeriod,
        input.broker,
        input.brokerLimit,
      )
      .first<SendRequestRow>();
    return row ? mapRecord(row) : null;
  }

  async insertError(input: InsertErrorInput): Promise<InsertErrorResult> {
    const row = await this.db
      .prepare(insertErrorSql)
      .bind(
        input.sendId,
        input.idempotencyKeyHmac,
        input.requestHash,
        input.sourceKind,
        input.sourceIdentityHmac,
        input.senderAddressHmac,
        input.senderDomain,
        input.recipientAddressHmac,
        input.recipientDomain,
        input.contentType,
        input.errorCode,
        input.quotaPeriod,
        input.createdAt,
        input.createdAt,
        input.expiresAt,
      )
      .first<SendRequestRow>();

    if (row) {
      return { kind: "inserted", record: mapRecord(row) };
    }

    const existing = await this.findByIdempotencyKey(input.idempotencyKeyHmac);
    if (!existing) {
      throw new Error("Unable to persist the error record.");
    }
    return { kind: "duplicate", record: existing };
  }

  async recordAttempt(input: AttemptInput): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO provider_attempts (
          attempt_id, send_id, broker, attempt_number, status, error_code, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        input.sendId,
        input.broker,
        input.attemptNumber,
        input.status,
        input.errorCode,
        input.startedAt,
        input.finishedAt,
      )
      .run();
  }

  async markSent(
    sendId: string,
    broker: Broker,
    providerMessageId: string,
    updatedAt: string,
  ): Promise<void> {
    await this.requireUpdate(
      this.db
        .prepare(
          `UPDATE send_requests
           SET status = 'SENT', reservation_state = 'CONSUMED', broker = ?,
               provider_message_id = ?, error_code = NULL, updated_at = ?
           WHERE send_id = ? AND status = 'PENDING'`,
        )
        .bind(broker, providerMessageId, updatedAt, sendId),
    );
  }

  async markUnknown(
    sendId: string,
    broker: Broker,
    errorCode: FmailErrorCode,
    updatedAt: string,
  ): Promise<void> {
    await this.requireUpdate(
      this.db
        .prepare(
          `UPDATE send_requests
           SET status = 'UNKNOWN', reservation_state = 'HELD', broker = ?, error_code = ?, updated_at = ?
           WHERE send_id = ? AND status = 'PENDING'`,
        )
        .bind(broker, errorCode, updatedAt, sendId),
    );
  }

  async markFailed(
    sendId: string,
    broker: Broker,
    errorCode: FmailErrorCode,
    updatedAt: string,
  ): Promise<void> {
    await this.requireUpdate(
      this.db
        .prepare(
          `UPDATE send_requests
           SET status = 'FAILED', reservation_state = 'RELEASED', broker = ?, error_code = ?, updated_at = ?
           WHERE send_id = ? AND status = 'PENDING'`,
        )
        .bind(broker, errorCode, updatedAt, sendId),
    );
  }

  async countCapacity(quotaPeriod: string): Promise<number> {
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM send_requests
         WHERE quota_period = ?
           AND reservation_state IN ('HELD', 'CONSUMED')
           AND status IN ('PENDING', 'SENT', 'UNKNOWN')`,
      )
      .bind(quotaPeriod)
      .first<{ count: number }>();
    return row?.count ?? 0;
  }

  async deleteExpired(now: string): Promise<number> {
    const result = await this.db
      .prepare("DELETE FROM send_requests WHERE expires_at < ?")
      .bind(now)
      .run();
    return result.meta.changes;
  }

  private async requireUpdate(statement: D1PreparedStatement): Promise<void> {
    const result = await statement.run();
    if (result.meta.changes !== 1) {
      throw new Error("Expected exactly one send row to be updated.");
    }
  }
}

function mapRecord(row: SendRequestRow): SendRecord {
  return {
    sendId: row.send_id,
    idempotencyKeyHmac: row.idempotency_key_hmac,
    requestHash: row.request_hash,
    sourceKind: row.source_kind,
    sourceIdentityHmac: row.source_identity_hmac,
    senderAddressHmac: row.sender_address_hmac,
    senderDomain: row.sender_domain,
    recipientAddressHmac: row.recipient_address_hmac,
    recipientDomain: row.recipient_domain,
    contentType: row.content_type,
    status: row.status,
    broker: row.broker,
    providerMessageId: row.provider_message_id,
    errorCode: row.error_code,
    quotaPeriod: row.quota_period,
    quotaBroker: row.quota_broker,
    reservationState: row.reservation_state,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  };
}
