import type { AppConfig } from "../src/config";
import type { Clock } from "../src/domain/clock";
import type { IdGenerator } from "../src/domain/id";
import type {
  Broker,
  NormalizedEmail,
  ProviderResult,
  SendEmailRequest,
} from "../src/domain/types";
import type { MxResolver } from "../src/mx/resolver";
import type { EmailProvider } from "../src/providers/types";

export function serviceConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    providers: [
      { broker: "aws-ses", weight: 2, limit: 2 },
      { broker: "cloudflare-email", weight: 1, limit: 1 },
    ],
    providerOrder: ["aws-ses", "cloudflare-email"],
    globalLimit: 3,
    warnThreshold: 2,
    maxMessageBytes: 20_000_000,
    retentionMonths: 6,
    hashKey: "test-address-hash-key-change-me-123456",
    allowedSenders: new Set(["sender@example.com"]),
    allowedRecipients: null,
    aws: null,
    cloudflare: null,
    httpEnabled: false,
    access: null,
    ...overrides,
  };
}

export function validInput(overrides: Partial<SendEmailRequest> = {}): SendEmailRequest {
  return {
    idempotencyKey: "idempotency-key-123456",
    from: "sender@example.com",
    to: "recipient@example.net",
    subject: "Hello",
    content: "<p>Hello</p>",
    contentType: "text/html",
    ...overrides,
  };
}

export function normalizedInput(overrides: Partial<NormalizedEmail> = {}): NormalizedEmail {
  return {
    ...validInput(),
    fromDomain: "example.com",
    toDomain: "example.net",
    ...overrides,
  };
}

export class FakeProvider implements EmailProvider {
  sendCount = 0;
  suppressionCount = 0;

  constructor(
    readonly broker: Broker,
    private readonly result: ProviderResult | (() => ProviderResult),
    private readonly suppression: boolean | Error = false,
  ) {}

  async send(_email: NormalizedEmail): Promise<ProviderResult> {
    this.sendCount += 1;
    return typeof this.result === "function" ? this.result() : this.result;
  }

  async checkSuppression(_address: string): Promise<boolean> {
    this.suppressionCount += 1;
    if (this.suppression instanceof Error) {
      throw this.suppression;
    }
    return this.suppression;
  }
}

export class FakeMxResolver implements MxResolver {
  constructor(private readonly result: boolean | Error = true) {}

  async hasMx(_domain: string): Promise<boolean> {
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

export class FixedClock implements Clock {
  constructor(private readonly date: Date) {}

  now(): Date {
    return new Date(this.date);
  }
}

export class SequentialIds implements IdGenerator {
  private value = 0;

  newId(): string {
    this.value += 1;
    return `id-${this.value}`;
  }
}
