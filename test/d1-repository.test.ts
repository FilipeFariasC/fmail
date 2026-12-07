import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { D1SendRepository } from "../src/storage/d1-repository";
import type { ReserveInput } from "../src/storage/repository";
import { resetDatabase } from "./database";

function reserveInput(overrides: Partial<ReserveInput> = {}): ReserveInput {
  return {
    sendId: crypto.randomUUID(),
    idempotencyKeyHmac: crypto.randomUUID(),
    requestHash: "request-hash",
    sourceKind: "internal",
    sourceIdentityHmac: null,
    senderAddressHmac: "sender-hmac",
    senderDomain: "example.com",
    recipientAddressHmac: "recipient-hmac",
    recipientDomain: "example.net",
    contentType: "text/html",
    quotaPeriod: "2026-12",
    quotaBroker: "aws-ses",
    globalLimit: 2,
    brokerLimit: 1,
    createdAt: "2026-12-06T00:00:00.000Z",
    expiresAt: "2027-06-06T00:00:00.000Z",
    ...overrides,
  };
}

describe("D1SendRepository", () => {
  let repository: D1SendRepository;

  beforeEach(async () => {
    await resetDatabase();
    repository = new D1SendRepository(env.DB);
  });

  it("enforces global and per-broker capacity atomically", async () => {
    const first = reserveInput();
    const duplicate = reserveInput({
      idempotencyKeyHmac: "second-key",
      quotaBroker: "aws-ses",
    });

    expect((await repository.reserve(first)).kind).toBe("reserved");
    expect((await repository.reserve(duplicate)).kind).toBe("capacity");

    const fallback = reserveInput({
      idempotencyKeyHmac: "fallback-key",
      quotaBroker: "cloudflare-email",
    });
    expect((await repository.reserve(fallback)).kind).toBe("reserved");

    const exhausted = reserveInput({
      idempotencyKeyHmac: "exhausted-key",
      quotaBroker: "cloudflare-email",
    });
    expect((await repository.reserve(exhausted)).kind).toBe("capacity");
  });

  it("does not overshoot the global limit under concurrent reservations", async () => {
    const reservations = Array.from({ length: 6 }, (_, index) =>
      reserveInput({
        sendId: `send-${index}`,
        idempotencyKeyHmac: `key-${index}`,
        globalLimit: 2,
        brokerLimit: 2,
      }),
    );

    const results = await Promise.all(reservations.map((input) => repository.reserve(input)));

    expect(results.filter((result) => result.kind === "reserved")).toHaveLength(2);
    expect(await repository.countCapacity("2026-12")).toBe(2);
  });

  it("returns the existing record for a duplicate idempotency key", async () => {
    const input = reserveInput();
    const first = await repository.reserve(input);
    const second = await repository.reserve({ ...input, sendId: crypto.randomUUID() });

    expect(first.kind).toBe("reserved");
    expect(second.kind).toBe("duplicate");
    if (first.kind === "reserved" && second.kind === "duplicate") {
      expect(second.record.sendId).toBe(first.record.sendId);
    }
  });

  it("switches brokers and marks a successful send as consumed", async () => {
    const reservation = await repository.reserve(reserveInput());
    expect(reservation.kind).toBe("reserved");
    if (reservation.kind !== "reserved") {
      return;
    }

    const switched = await repository.switchBroker({
      sendId: reservation.record.sendId,
      broker: "cloudflare-email",
      quotaPeriod: "2026-12",
      brokerLimit: 1,
      updatedAt: "2026-12-06T00:01:00.000Z",
    });

    expect(switched?.quotaBroker).toBe("cloudflare-email");

    await repository.markSent(
      reservation.record.sendId,
      "cloudflare-email",
      "provider-message-id",
      "2026-12-06T00:02:00.000Z",
    );

    const record = await repository.findByIdempotencyKey(reservation.record.idempotencyKeyHmac);
    expect(record?.status).toBe("SENT");
    expect(record?.reservationState).toBe("CONSUMED");
    expect(record?.broker).toBe("cloudflare-email");
    expect(record?.providerMessageId).toBe("provider-message-id");
  });

  it("stores terminal errors and deletes expired records", async () => {
    const input = reserveInput();
    const error = await repository.insertError({
      sendId: input.sendId,
      idempotencyKeyHmac: input.idempotencyKeyHmac,
      requestHash: input.requestHash,
      sourceKind: input.sourceKind,
      sourceIdentityHmac: input.sourceIdentityHmac,
      senderAddressHmac: input.senderAddressHmac,
      senderDomain: input.senderDomain,
      recipientAddressHmac: input.recipientAddressHmac,
      recipientDomain: input.recipientDomain,
      contentType: input.contentType,
      quotaPeriod: input.quotaPeriod,
      errorCode: "SUPPRESSION_LOOKUP_ERROR",
      createdAt: input.createdAt,
      expiresAt: input.expiresAt,
    });

    expect(error.record.status).toBe("ERROR");
    expect(error.record.reservationState).toBe("RELEASED");
    expect(await repository.countCapacity(input.quotaPeriod)).toBe(0);
    expect(await repository.deleteExpired("2027-06-07T00:00:00.000Z")).toBe(1);
  });

  it("counts consumed capacity and cascades attempts on retention", async () => {
    const reservation = await repository.reserve(reserveInput());
    expect(reservation.kind).toBe("reserved");
    if (reservation.kind !== "reserved") {
      return;
    }

    await repository.markSent(
      reservation.record.sendId,
      "aws-ses",
      "provider-message-id",
      "2026-12-06T00:02:00.000Z",
    );
    await repository.recordAttempt({
      sendId: reservation.record.sendId,
      broker: "aws-ses",
      attemptNumber: 1,
      status: "ACCEPTED",
      errorCode: null,
      startedAt: "2026-12-06T00:01:00.000Z",
      finishedAt: "2026-12-06T00:02:00.000Z",
    });

    expect(await repository.countCapacity("2026-12")).toBe(1);
    expect(await repository.deleteExpired("2027-06-07T00:00:00.000Z")).toBeGreaterThanOrEqual(1);

    const attempts = await env.DB.prepare("SELECT COUNT(*) AS count FROM provider_attempts").first<{
      count: number;
    }>();
    expect(attempts?.count).toBe(0);
  });
});
