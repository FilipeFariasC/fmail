import type { AppConfig } from "../src/config";
import type { Clock } from "../src/domain/clock";
import type { IdGenerator } from "../src/domain/id";
import type { TemplateRepository } from "../src/domain/template-repository";
import type {
  Broker,
  NormalizedEmail,
  ProviderResult,
  SendEmailRequest,
  StoredTemplate,
  StoredTemplateSendEmailRequest,
  TemplateSendEmailRequest,
} from "../src/domain/types";
import type { MxResolver } from "../src/mx/resolver";
import type { EmailProvider } from "../src/providers/types";

export function serviceConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    environment: "local",
    localHttpAuthBypass: false,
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

export function validTemplateInput(
  overrides: Partial<TemplateSendEmailRequest> = {},
): TemplateSendEmailRequest {
  return {
    idempotencyKey: "idempotency-key-123456",
    from: "sender@example.com",
    to: "recipient@example.net",
    subject: "Hello",
    template: "<p>Hello {{name}}</p>",
    templateData: { name: "world" },
    contentType: "text/html",
    ...overrides,
  };
}

export function validStoredTemplateInput(
  overrides: Partial<StoredTemplateSendEmailRequest> = {},
): StoredTemplateSendEmailRequest {
  return {
    idempotencyKey: "idempotency-key-123456",
    from: "sender@example.com",
    to: "recipient@example.net",
    subject: "Hello",
    templateId: "welcome",
    templateData: { name: "world" },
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
  readonly sentRecipients: string[] = [];
  readonly sentEmails: NormalizedEmail[] = [];

  constructor(
    readonly broker: Broker,
    private readonly result: ProviderResult | (() => ProviderResult),
    private readonly suppression: boolean | Error = false,
  ) {}

  async send(email: NormalizedEmail): Promise<ProviderResult> {
    this.sendCount += 1;
    this.sentRecipients.push(email.to);
    this.sentEmails.push(email);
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

export interface CapturedFetchCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

// Emulates the Workers native fetch receiver rule: calling fetch as a method
// of another object throws "Illegal invocation". A plain stub would not catch
// that regression.
export function receiverCheckedFetch(respond: (url: string) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: CapturedFetchCall[];
} {
  const calls: CapturedFetchCall[] = [];
  const fetcher = function (
    this: unknown,
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    if (this !== undefined && this !== globalThis) {
      return Promise.reject(new TypeError("Illegal invocation"));
    }
    const url = input instanceof Request ? input.url : input.toString();
    calls.push({ url, init });
    return Promise.resolve(respond(url));
  } as typeof fetch;
  return { fetch: fetcher, calls };
}

export class FakeMxResolver implements MxResolver {
  lookupCount = 0;

  constructor(private readonly result: boolean | Error = true) {}

  async hasMx(_domain: string): Promise<boolean> {
    this.lookupCount += 1;
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }
}

export class FakeTemplateRepository implements TemplateRepository {
  private readonly templates = new Map<string, StoredTemplate>();

  add(template: StoredTemplate): void {
    this.templates.set(template.templateId, template);
  }

  async findById(templateId: string): Promise<StoredTemplate | null> {
    return this.templates.get(templateId) ?? null;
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
