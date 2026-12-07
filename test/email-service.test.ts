import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmailService } from "../src/app/email-service";
import { Hasher } from "../src/domain/hash";
import { D1SendRepository } from "../src/storage/d1-repository";
import { resetDatabase } from "./database";
import {
  FakeMxResolver,
  FakeProvider,
  FixedClock,
  SequentialIds,
  serviceConfig,
  validInput,
} from "./helpers";

const hashKey = "test-address-hash-key-change-me-123456";
const now = new Date("2026-12-06T12:00:00.000Z");

function buildService(
  aws: FakeProvider,
  cloudflare: FakeProvider,
  options: {
    mx?: FakeMxResolver;
    config?: ReturnType<typeof serviceConfig>;
  } = {},
) {
  const repository = new D1SendRepository(env.DB);
  const service = new EmailService({
    config: options.config ?? serviceConfig(),
    repository,
    providers: [aws, cloudflare],
    hasher: new Hasher(hashKey),
    mxResolver: options.mx ?? new FakeMxResolver(true),
    clock: new FixedClock(now),
    ids: new SequentialIds(),
  });
  return { service, repository };
}

describe("EmailService", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends through AWS first and records source metadata", async () => {
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service, repository } = buildService(aws, cloudflare);

    const result = await service.send(validInput(), {
      kind: "http",
      identityHmac: "identity-hmac",
    });

    expect(result.status).toBe("SENT");
    expect(result.broker).toBe("aws-ses");
    expect(result.providerMessageId).toBe("aws-message");
    expect(aws.sendCount).toBe(1);
    expect(cloudflare.sendCount).toBe(0);

    const record = await repository.findByIdempotencyKey(
      await new Hasher(hashKey).hmac(validInput().idempotencyKey),
    );
    expect(record?.sourceKind).toBe("http");
    expect(record?.sourceIdentityHmac).toBe("identity-hmac");
    expect(record?.status).toBe("SENT");
    expect(record?.reservationState).toBe("CONSUMED");
  });

  it("falls back to Cloudflare after a definite AWS rejection", async () => {
    const aws = new FakeProvider("aws-ses", {
      kind: "rejected",
      code: "PROVIDER_REJECTED",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service } = buildService(aws, cloudflare);

    const result = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });

    expect(result.status).toBe("SENT");
    expect(result.broker).toBe("cloudflare-email");
    expect(aws.sendCount).toBe(1);
    expect(cloudflare.sendCount).toBe(1);
  });

  it("releases capacity when every provider rejects", async () => {
    const aws = new FakeProvider("aws-ses", {
      kind: "rejected",
      code: "PROVIDER_REJECTED",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "rejected",
      code: "PROVIDER_REJECTED",
    });
    const { service, repository } = buildService(aws, cloudflare);

    const result = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });

    expect(result.status).toBe("FAILED");
    expect(result.broker).toBe("cloudflare-email");
    expect(aws.sendCount).toBe(1);
    expect(cloudflare.sendCount).toBe(1);

    const record = await repository.findByIdempotencyKey(
      await new Hasher(hashKey).hmac(validInput().idempotencyKey),
    );
    expect(record?.status).toBe("FAILED");
    expect(record?.reservationState).toBe("RELEASED");
  });

  it("stops on an ambiguous AWS timeout and never falls back", async () => {
    const aws = new FakeProvider("aws-ses", {
      kind: "ambiguous",
      code: "PROVIDER_UNAVAILABLE",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service, repository } = buildService(aws, cloudflare);

    const result = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });

    expect(result.status).toBe("UNKNOWN");
    expect(result.broker).toBe("aws-ses");
    expect(cloudflare.sendCount).toBe(0);

    const record = await repository.findByIdempotencyKey(
      await new Hasher(hashKey).hmac(validInput().idempotencyKey),
    );
    expect(record?.status).toBe("UNKNOWN");
    expect(record?.reservationState).toBe("HELD");
  });

  it("returns the existing result for a duplicate idempotency key", async () => {
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service } = buildService(aws, cloudflare);

    const first = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });
    const second = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });

    expect(first.status).toBe("SENT");
    expect(second.status).toBe("SENT");
    expect(second.duplicate).toBe(true);
    expect(second.sendId).toBe(first.sendId);
    expect(aws.sendCount).toBe(1);
  });

  it("rejects a recipient outside the configured allowlist", async () => {
    const config = serviceConfig({
      allowedRecipients: new Set(["allowed@example.net"]),
    });
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service } = buildService(aws, cloudflare, { config });

    const result = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });

    expect(result.status).toBe("ERROR");
    expect(result.errorCode).toBe("RECIPIENT_NOT_ALLOWED");
    expect(aws.sendCount).toBe(0);
    expect(cloudflare.sendCount).toBe(0);
  });

  it("rejects the same idempotency key with different content", async () => {
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service } = buildService(aws, cloudflare);

    await service.send(validInput(), { kind: "internal", identityHmac: null });
    const conflict = await service.send(validInput({ subject: "Different subject" }), {
      kind: "internal",
      identityHmac: null,
    });

    expect(conflict.status).toBe("ERROR");
    expect(conflict.errorCode).toBe("IDEMPOTENCY_CONFLICT");
    expect(aws.sendCount).toBe(1);
  });

  it("fails closed when suppression lookup fails", async () => {
    const aws = new FakeProvider(
      "aws-ses",
      { kind: "accepted", messageId: "aws-message" },
      new Error("suppression unavailable"),
    );
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service, repository } = buildService(aws, cloudflare);

    const result = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });

    expect(result.status).toBe("ERROR");
    expect(result.errorCode).toBe("SUPPRESSION_LOOKUP_ERROR");
    expect(aws.sendCount).toBe(0);

    const record = await repository.findByIdempotencyKey(
      await new Hasher(hashKey).hmac(validInput().idempotencyKey),
    );
    expect(record?.status).toBe("ERROR");
    expect(record?.reservationState).toBe("RELEASED");
  });

  it("rejects a domain without MX records", async () => {
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service } = buildService(aws, cloudflare, {
      mx: new FakeMxResolver(false),
    });

    const result = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });

    expect(result.status).toBe("ERROR");
    expect(result.errorCode).toBe("MX_LOOKUP_FAILED");
    expect(aws.sendCount).toBe(0);
    expect(aws.suppressionCount).toBe(0);
  });

  it("logs a warning when capacity reaches the configured threshold", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const config = serviceConfig({ warnThreshold: 1 });
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service } = buildService(aws, cloudflare, { config });

    await service.send(validInput(), { kind: "internal", identityHmac: null });

    expect(warning).toHaveBeenCalledWith(
      "fmail_quota_warning",
      expect.objectContaining({ usage: 1, threshold: 1, limit: 3 }),
    );
    warning.mockRestore();
  });

  it("rejects a send when the monthly quota is exhausted", async () => {
    const config = serviceConfig({
      globalLimit: 1,
      providers: [
        { broker: "aws-ses", weight: 2, limit: 1 },
        { broker: "cloudflare-email", weight: 1, limit: 0 },
      ],
    });
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service } = buildService(aws, cloudflare, { config });

    const first = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });
    const second = await service.send(
      validInput({ idempotencyKey: "second-idempotency-key-12345" }),
      { kind: "internal", identityHmac: null },
    );

    expect(first.status).toBe("SENT");
    expect(second.status).toBe("ERROR");
    expect(second.errorCode).toBe("QUOTA_EXHAUSTED");
    expect(aws.sendCount).toBe(1);
  });
});
