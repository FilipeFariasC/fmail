import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
});

import { AwsSesApiError, type AwsSesApi } from "../src/providers/aws-ses/api";
import { AwsSesProvider } from "../src/providers/aws-ses/provider";
import type { CloudflareSuppressionApi } from "../src/providers/cloudflare-email/api";
import { CloudflareEmailProvider } from "../src/providers/cloudflare-email/provider";
import { normalizedInput } from "./helpers";

class FakeAwsApi implements AwsSesApi {
  constructor(
    private readonly result: { messageId: string } | Error,
    private readonly suppressed = false,
  ) {}

  async sendRaw(_to: string, _rawBase64: string): Promise<{ messageId: string }> {
    if (this.result instanceof Error) {
      throw this.result;
    }
    return this.result;
  }

  async isSuppressed(_address: string): Promise<boolean> {
    return this.suppressed;
  }
}

class FakeSuppressionApi implements CloudflareSuppressionApi {
  async isSuppressed(_address: string): Promise<boolean> {
    return false;
  }
}

describe("AwsSesProvider", () => {
  it("maps a successful SES response", async () => {
    const provider = new AwsSesProvider(new FakeAwsApi({ messageId: "ses-message" }));

    await expect(provider.send(normalizedInput())).resolves.toEqual({
      kind: "accepted",
      messageId: "ses-message",
    });
  });

  it("maps a 5xx SES response to an ambiguous result", async () => {
    const provider = new AwsSesProvider(new FakeAwsApi(new AwsSesApiError(500, "InternalError")));

    await expect(provider.send(normalizedInput())).resolves.toEqual({
      kind: "ambiguous",
      code: "PROVIDER_UNAVAILABLE",
    });
  });

  it("maps a 400 SES response to a definite rejection", async () => {
    const provider = new AwsSesProvider(new FakeAwsApi(new AwsSesApiError(400, "MessageRejected")));

    await expect(provider.send(normalizedInput())).resolves.toEqual({
      kind: "rejected",
      code: "PROVIDER_REJECTED",
    });
  });

  it("maps a 2xx response without a message ID to an ambiguous result", async () => {
    const provider = new AwsSesProvider(
      new FakeAwsApi(new AwsSesApiError(200, "MissingMessageId")),
    );

    await expect(provider.send(normalizedInput())).resolves.toEqual({
      kind: "ambiguous",
      code: "PROVIDER_UNAVAILABLE",
    });
  });

  it("maps an unparseable provider response to an ambiguous result", async () => {
    const provider = new AwsSesProvider(new FakeAwsApi(new SyntaxError("unsafe body")));

    await expect(provider.send(normalizedInput())).resolves.toEqual({
      kind: "ambiguous",
      code: "PROVIDER_UNAVAILABLE",
    });
  });
});

describe("CloudflareEmailProvider", () => {
  it("maps a successful binding response", async () => {
    const binding = {
      send: async () => ({ messageId: "cloudflare-message" }),
    } as SendEmail;
    const provider = new CloudflareEmailProvider(binding, new FakeSuppressionApi());

    await expect(provider.send(normalizedInput())).resolves.toEqual({
      kind: "accepted",
      messageId: "cloudflare-message",
    });
  });

  it("maps a suppressed recipient to a definite rejection", async () => {
    const binding = {
      send: async () => {
        const error = new Error("suppressed") as Error & { code: string };
        error.code = "E_RECIPIENT_SUPPRESSED";
        throw error;
      },
    } as SendEmail;
    const provider = new CloudflareEmailProvider(binding, new FakeSuppressionApi());

    await expect(provider.send(normalizedInput())).resolves.toEqual({
      kind: "rejected",
      code: "PROVIDER_REJECTED",
    });
  });

  it("maps an internal provider error to an ambiguous result", async () => {
    const binding = {
      send: async () => {
        const error = new Error("internal") as Error & { code: string };
        error.code = "E_INTERNAL_SERVER_ERROR";
        throw error;
      },
    } as SendEmail;
    const provider = new CloudflareEmailProvider(binding, new FakeSuppressionApi());

    await expect(provider.send(normalizedInput())).resolves.toEqual({
      kind: "ambiguous",
      code: "PROVIDER_UNAVAILABLE",
    });
  });

  it("logs only a bounded code for provider errors", async () => {
    const error = new Error("recipient@example.net was rejected with raw details") as Error & {
      code: string;
    };
    error.code = "E_INTERNAL_SERVER_ERROR";
    const binding = {
      send: async () => {
        throw error;
      },
    } as SendEmail;
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const provider = new CloudflareEmailProvider(binding, new FakeSuppressionApi());

    await expect(provider.send(normalizedInput())).resolves.toEqual({
      kind: "ambiguous",
      code: "PROVIDER_UNAVAILABLE",
    });

    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).toContain("PROVIDER_UNAVAILABLE");
    expect(logged).not.toContain("recipient@example.net");
    expect(logged).not.toContain("raw details");
  });
});
