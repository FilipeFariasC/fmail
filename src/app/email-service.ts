import type { AppConfig } from "../config";
import { addMonths, quotaPeriod, type Clock } from "../domain/clock";
import { errorResult, FmailValidationError } from "../domain/errors";
import type { Hasher } from "../domain/hash";
import type { IdGenerator } from "../domain/id";
import type {
  Broker,
  FmailErrorCode,
  NormalizedEmail,
  ProviderResult,
  RequestSource,
  SendEmailResult,
  SendRecord,
} from "../domain/types";
import { parseSendEmailRequest } from "../domain/validation";
import type { MxResolver } from "../mx/resolver";
import type { EmailProvider } from "../providers/types";
import type { SendRepository } from "../storage/repository";

export interface EmailServiceDependencies {
  config: AppConfig;
  repository: SendRepository;
  providers: EmailProvider[];
  hasher: Hasher;
  mxResolver: MxResolver;
  clock: Clock;
  ids: IdGenerator;
}

interface Fingerprint {
  email: NormalizedEmail;
  idempotencyKeyHmac: string;
  requestHash: string;
  senderAddressHmac: string;
  recipientAddressHmac: string;
}

export class EmailService {
  constructor(private readonly deps: EmailServiceDependencies) {}

  async send(
    input: unknown,
    source: RequestSource,
    requestId: string = this.deps.ids.newId(),
  ): Promise<SendEmailResult> {
    let email: NormalizedEmail;
    try {
      email = parseSendEmailRequest(input, this.deps.config.maxMessageBytes);
    } catch (error) {
      if (error instanceof FmailValidationError) {
        return errorResult(requestId, error.code);
      }
      throw error;
    }

    const fingerprint = await this.fingerprint(email);
    if (!this.deps.config.allowedSenders.has(email.from)) {
      return this.recordError(fingerprint, source, "SENDER_NOT_ALLOWED", requestId);
    }
    if (
      this.deps.config.allowedRecipients !== null &&
      !this.deps.config.allowedRecipients.has(email.to)
    ) {
      return this.recordError(fingerprint, source, "RECIPIENT_NOT_ALLOWED", requestId);
    }

    const existing = await this.deps.repository.findByIdempotencyKey(
      fingerprint.idempotencyKeyHmac,
    );
    if (existing) {
      return this.duplicateResult(existing, fingerprint.requestHash, requestId);
    }

    try {
      if (!(await this.deps.mxResolver.hasMx(email.toDomain))) {
        return this.recordError(fingerprint, source, "MX_LOOKUP_FAILED", requestId);
      }
    } catch {
      return this.recordError(fingerprint, source, "MX_LOOKUP_FAILED", requestId);
    }

    for (const provider of this.deps.providers) {
      try {
        if (await provider.checkSuppression(email.to)) {
          return this.recordError(fingerprint, source, "SUPPRESSED_RECIPIENT", requestId);
        }
      } catch {
        return this.recordError(fingerprint, source, "SUPPRESSION_LOOKUP_ERROR", requestId);
      }
    }

    return this.deliver(fingerprint, source, requestId);
  }

  private async deliver(
    fingerprint: Fingerprint,
    source: RequestSource,
    requestId: string,
  ): Promise<SendEmailResult> {
    const now = this.deps.clock.now();
    const period = quotaPeriod(now);
    const createdAt = now.toISOString();
    const expiresAt = addMonths(now, this.deps.config.retentionMonths).toISOString();
    let record: SendRecord | null = null;
    let lastBroker: Broker | null = null;
    let lastCode: FmailErrorCode = "PROVIDER_UNAVAILABLE";
    let attemptNumber = 0;
    const providerByBroker = new Map(
      this.deps.providers.map((provider) => [provider.broker, provider]),
    );

    for (const quota of this.deps.config.providers) {
      const provider = providerByBroker.get(quota.broker);
      if (!provider) {
        throw new Error(`Provider adapter missing for ${quota.broker}.`);
      }

      if (record === null) {
        const reservation = await this.deps.repository.reserve({
          sendId: this.deps.ids.newId(),
          idempotencyKeyHmac: fingerprint.idempotencyKeyHmac,
          requestHash: fingerprint.requestHash,
          sourceKind: source.kind,
          sourceIdentityHmac: source.identityHmac,
          senderAddressHmac: fingerprint.senderAddressHmac,
          senderDomain: fingerprint.email.fromDomain,
          recipientAddressHmac: fingerprint.recipientAddressHmac,
          recipientDomain: fingerprint.email.toDomain,
          contentType: fingerprint.email.contentType,
          quotaPeriod: period,
          quotaBroker: quota.broker,
          globalLimit: this.deps.config.globalLimit,
          brokerLimit: quota.limit,
          createdAt,
          expiresAt,
        });

        if (reservation.kind === "capacity") {
          continue;
        }
        if (reservation.kind === "duplicate") {
          return this.duplicateResult(reservation.record, fingerprint.requestHash, requestId);
        }
        record = reservation.record;
      } else {
        const switched = await this.deps.repository.switchBroker({
          sendId: record.sendId,
          broker: quota.broker,
          quotaPeriod: period,
          brokerLimit: quota.limit,
          updatedAt: createdAt,
        });
        if (!switched) {
          continue;
        }
        record = switched;
      }

      attemptNumber += 1;
      lastBroker = provider.broker;
      const startedAt = this.deps.clock.now().toISOString();
      const result = await this.invoke(provider, fingerprint.email);
      const finishedAt = this.deps.clock.now().toISOString();

      if (result.kind === "accepted") {
        await this.deps.repository.recordAttempt({
          sendId: record.sendId,
          broker: provider.broker,
          attemptNumber,
          status: "ACCEPTED",
          errorCode: null,
          startedAt,
          finishedAt,
        });
        await this.deps.repository.markSent(
          record.sendId,
          provider.broker,
          result.messageId,
          finishedAt,
        );
        await this.warnIfNeeded(period);
        return {
          sendId: record.sendId,
          status: "SENT",
          broker: provider.broker,
          providerMessageId: result.messageId,
          requestId,
          duplicate: false,
        };
      }

      lastCode = result.code;
      await this.deps.repository.recordAttempt({
        sendId: record.sendId,
        broker: provider.broker,
        attemptNumber,
        status: result.kind === "rejected" ? "REJECTED" : "AMBIGUOUS",
        errorCode: result.code,
        startedAt,
        finishedAt,
      });

      if (result.kind === "ambiguous") {
        await this.deps.repository.markUnknown(
          record.sendId,
          provider.broker,
          result.code,
          finishedAt,
        );
        await this.warnIfNeeded(period);
        return {
          sendId: record.sendId,
          status: "UNKNOWN",
          broker: provider.broker,
          errorCode: result.code,
          requestId,
          duplicate: false,
        };
      }
    }

    if (record === null) {
      return this.recordError(fingerprint, source, "QUOTA_EXHAUSTED", requestId);
    }

    const broker = lastBroker ?? record.quotaBroker ?? this.deps.config.providers[0]?.broker;
    if (!broker) {
      return this.recordError(fingerprint, source, "CONFIGURATION_ERROR", requestId);
    }

    const updatedAt = this.deps.clock.now().toISOString();
    await this.deps.repository.markFailed(record.sendId, broker, lastCode, updatedAt);
    return {
      sendId: record.sendId,
      status: "FAILED",
      broker,
      errorCode: lastCode,
      requestId,
      duplicate: false,
    };
  }

  private async warnIfNeeded(period: string): Promise<void> {
    try {
      const usage = await this.deps.repository.countCapacity(period);
      if (usage >= this.deps.config.warnThreshold) {
        console.warn("fmail_quota_warning", {
          period,
          usage,
          threshold: this.deps.config.warnThreshold,
          limit: this.deps.config.globalLimit,
        });
      }
    } catch {
      console.error("fmail_quota_warning_error", { period });
    }
  }

  private async invoke(provider: EmailProvider, email: NormalizedEmail): Promise<ProviderResult> {
    try {
      return await provider.send(email);
    } catch {
      return { kind: "ambiguous", code: "PROVIDER_UNAVAILABLE" };
    }
  }

  private async fingerprint(email: NormalizedEmail): Promise<Fingerprint> {
    const [idempotencyKeyHmac, requestHash, senderAddressHmac, recipientAddressHmac] =
      await Promise.all([
        this.deps.hasher.hmac(email.idempotencyKey),
        this.deps.hasher.requestHash(email),
        this.deps.hasher.hmac(email.from),
        this.deps.hasher.hmac(email.to),
      ]);

    return {
      email,
      idempotencyKeyHmac,
      requestHash,
      senderAddressHmac,
      recipientAddressHmac,
    };
  }

  private async recordError(
    fingerprint: Fingerprint,
    source: RequestSource,
    code: FmailErrorCode,
    requestId: string,
  ): Promise<SendEmailResult> {
    const now = this.deps.clock.now();
    const result = await this.deps.repository.insertError({
      sendId: this.deps.ids.newId(),
      idempotencyKeyHmac: fingerprint.idempotencyKeyHmac,
      requestHash: fingerprint.requestHash,
      sourceKind: source.kind,
      sourceIdentityHmac: source.identityHmac,
      senderAddressHmac: fingerprint.senderAddressHmac,
      senderDomain: fingerprint.email.fromDomain,
      recipientAddressHmac: fingerprint.recipientAddressHmac,
      recipientDomain: fingerprint.email.toDomain,
      contentType: fingerprint.email.contentType,
      quotaPeriod: quotaPeriod(now),
      errorCode: code,
      createdAt: now.toISOString(),
      expiresAt: addMonths(now, this.deps.config.retentionMonths).toISOString(),
    });

    if (result.kind === "duplicate") {
      if (result.record.requestHash !== fingerprint.requestHash) {
        return errorResult(requestId, "IDEMPOTENCY_CONFLICT", {
          sendId: result.record.sendId,
          duplicate: true,
        });
      }
      return this.resultFromRecord(result.record, requestId, true);
    }

    return errorResult(requestId, code, { sendId: result.record.sendId });
  }

  private duplicateResult(
    record: SendRecord,
    requestHash: string,
    requestId: string,
  ): SendEmailResult {
    if (record.requestHash !== requestHash) {
      return errorResult(requestId, "IDEMPOTENCY_CONFLICT", {
        sendId: record.sendId,
        duplicate: true,
      });
    }
    return this.resultFromRecord(record, requestId, true);
  }

  private resultFromRecord(
    record: SendRecord,
    requestId: string,
    duplicate: boolean,
  ): SendEmailResult {
    return {
      sendId: record.sendId,
      status: record.status,
      broker: record.broker,
      ...(record.providerMessageId ? { providerMessageId: record.providerMessageId } : {}),
      ...(record.errorCode ? { errorCode: record.errorCode } : {}),
      requestId,
      duplicate,
    };
  }
}
