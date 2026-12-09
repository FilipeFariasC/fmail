import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmailService } from "../src/app/email-service";
import { Hasher } from "../src/domain/hash";
import { DohMxResolver } from "../src/mx/doh";
import type { MxResolver } from "../src/mx/resolver";
import { D1SendRepository } from "../src/storage/d1-repository";
import { resetDatabase } from "./database";
import {
  FakeMxResolver,
  FakeProvider,
  FixedClock,
  receiverCheckedFetch,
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
    mx?: MxResolver;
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
    vi.unstubAllGlobals();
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
    const mx = new FakeMxResolver(true);
    const { service } = buildService(aws, cloudflare, { mx });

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
    expect(mx.lookupCount).toBe(1);
    expect(aws.suppressionCount).toBe(1);
  });

  it("rejects a sender outside the configured allowlist before DNS or suppression", async () => {
    const config = serviceConfig({
      allowedSenders: new Set(["other@example.com"]),
    });
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const mx = new FakeMxResolver(true);
    const { service, repository } = buildService(aws, cloudflare, { config, mx });

    const result = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });

    expect(result.status).toBe("ERROR");
    expect(result.errorCode).toBe("SENDER_NOT_ALLOWED");
    expect(result.sendId).not.toBeNull();
    expect(mx.lookupCount).toBe(0);
    expect(aws.suppressionCount).toBe(0);
    expect(aws.sendCount).toBe(0);

    const record = await repository.findByIdempotencyKey(
      await new Hasher(hashKey).hmac(validInput().idempotencyKey),
    );
    expect(record?.status).toBe("ERROR");
    expect(record?.errorCode).toBe("SENDER_NOT_ALLOWED");
    expect(record?.reservationState).toBe("RELEASED");
  });

  it("rejects a recipient outside the configured allowlist before DNS or suppression", async () => {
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
    const mx = new FakeMxResolver(true);
    const { service, repository } = buildService(aws, cloudflare, { config, mx });

    const result = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });

    expect(result.status).toBe("ERROR");
    expect(result.errorCode).toBe("RECIPIENT_NOT_ALLOWED");
    expect(mx.lookupCount).toBe(0);
    expect(aws.suppressionCount).toBe(0);
    expect(aws.sendCount).toBe(0);
    expect(cloudflare.sendCount).toBe(0);

    const record = await repository.findByIdempotencyKey(
      await new Hasher(hashKey).hmac(validInput().idempotencyKey),
    );
    expect(record?.status).toBe("ERROR");
    expect(record?.errorCode).toBe("RECIPIENT_NOT_ALLOWED");
  });

  it("keeps concurrent sends isolated", async () => {
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service } = buildService(aws, cloudflare);

    const [first, second] = await Promise.all([
      service.send(
        validInput({
          idempotencyKey: "first-idempotency-key-123456",
          to: "first@example.net",
        }),
        { kind: "internal", identityHmac: null },
      ),
      service.send(
        validInput({
          idempotencyKey: "second-idempotency-key-123456",
          to: "second@example.net",
        }),
        { kind: "internal", identityHmac: null },
      ),
    ]);

    expect(first.status).toBe("SENT");
    expect(second.status).toBe("SENT");
    expect(first.sendId).not.toBe(second.sendId);
    expect(aws.sentRecipients.sort()).toEqual(["first@example.net", "second@example.net"]);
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

  it("returns a syntax error without creating a send record", async () => {
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service, repository } = buildService(aws, cloudflare);
    const input = validInput({ to: "not-an-email" });

    const result = await service.send(input, {
      kind: "internal",
      identityHmac: null,
    });

    expect(result.status).toBe("ERROR");
    expect(result.errorCode).toBe("RECIPIENT_SYNTAX");
    expect(result.sendId).toBeNull();
    expect(aws.sendCount).toBe(0);

    const record = await repository.findByIdempotencyKey(
      await new Hasher(hashKey).hmac(input.idempotencyKey),
    );
    expect(record).toBeNull();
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
    expect(cloudflare.suppressionCount).toBe(0);

    const record = await repository.findByIdempotencyKey(
      await new Hasher(hashKey).hmac(validInput().idempotencyKey),
    );
    expect(record?.status).toBe("ERROR");
    expect(record?.reservationState).toBe("RELEASED");
  });

  it("rejects a suppressed recipient before any provider send", async () => {
    const aws = new FakeProvider("aws-ses", { kind: "accepted", messageId: "aws-message" }, true);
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
    expect(result.errorCode).toBe("SUPPRESSED_RECIPIENT");
    expect(aws.sendCount).toBe(0);
    expect(cloudflare.suppressionCount).toBe(0);

    const record = await repository.findByIdempotencyKey(
      await new Hasher(hashKey).hmac(validInput().idempotencyKey),
    );
    expect(record?.status).toBe("ERROR");
    expect(record?.errorCode).toBe("SUPPRESSED_RECIPIENT");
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

  it("fails closed when the MX resolver throws", async () => {
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service, repository } = buildService(aws, cloudflare, {
      mx: new FakeMxResolver(new Error("dns unavailable")),
    });

    const result = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });

    expect(result.status).toBe("ERROR");
    expect(result.errorCode).toBe("MX_LOOKUP_FAILED");
    expect(aws.suppressionCount).toBe(0);
    expect(aws.sendCount).toBe(0);

    const record = await repository.findByIdempotencyKey(
      await new Hasher(hashKey).hmac(validInput().idempotencyKey),
    );
    expect(record?.status).toBe("ERROR");
    expect(record?.errorCode).toBe("MX_LOOKUP_FAILED");
  });

  it("passes the MX stage with the real DoH resolver", async () => {
    const captured = receiverCheckedFetch(
      () =>
        new Response(JSON.stringify({ Status: 0, Answer: [{ type: 15 }] }), {
          status: 200,
          headers: { "content-type": "application/dns-json" },
        }),
    );
    vi.stubGlobal("fetch", captured.fetch);
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service } = buildService(aws, cloudflare, {
      mx: new DohMxResolver("https://dns.example/query", 1_000),
    });

    const result = await service.send(validInput(), {
      kind: "internal",
      identityHmac: null,
    });

    expect(result.status).toBe("SENT");
    expect(aws.sendCount).toBe(1);
    expect(captured.calls).toHaveLength(1);
  });

  it("fails closed when the real DoH resolver finds no MX record", async () => {
    const captured = receiverCheckedFetch(
      () =>
        new Response(JSON.stringify({ Status: 0, Answer: [] }), {
          status: 200,
          headers: { "content-type": "application/dns-json" },
        }),
    );
    vi.stubGlobal("fetch", captured.fetch);
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service } = buildService(aws, cloudflare, {
      mx: new DohMxResolver("https://dns.example/query", 1_000),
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

  it("does not log request content or addresses", async () => {
    const spies = (["log", "warn", "error"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const aws = new FakeProvider("aws-ses", {
      kind: "accepted",
      messageId: "aws-message",
    });
    const cloudflare = new FakeProvider("cloudflare-email", {
      kind: "accepted",
      messageId: "cloudflare-message",
    });
    const { service } = buildService(aws, cloudflare);
    const input = validInput({
      idempotencyKey: "canary-idempotency-key-123456",
      to: "canary-to@canary-domain.example",
      subject: "canary-subject",
      content: "canary-body",
    });

    await service.send(input, { kind: "internal", identityHmac: null });

    const logged = spies
      .flatMap((spy) => spy.mock.calls)
      .map((args) => args.map((argument) => JSON.stringify(argument)).join(" "))
      .join(" ");
    for (const canary of [
      "canary-idempotency-key-123456",
      "canary-to",
      "canary-domain.example",
      "canary-subject",
      "canary-body",
    ]) {
      expect(logged).not.toContain(canary);
    }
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
