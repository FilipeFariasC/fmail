import { afterEach, describe, expect, it, vi } from "vitest";
import type { AwsConfig } from "../src/config";
import { AwsSesApiError, AwsSesHttpApi, type AwsHttpClient } from "../src/providers/aws-ses/api";

afterEach(() => {
  vi.restoreAllMocks();
});

const config: AwsConfig = {
  region: "us-east-1",
  accessKeyId: "access-key",
  secretAccessKey: "secret-key",
};

class FakeClient implements AwsHttpClient {
  constructor(
    private readonly handler: (input: string | URL, init?: RequestInit) => Promise<Response>,
  ) {}

  fetch(input: string | URL, init?: RequestInit): Promise<Response> {
    return this.handler(input, init);
  }
}

describe("AwsSesHttpApi", () => {
  it("sends a raw message and returns the message ID", async () => {
    const client = new FakeClient(
      async () => new Response(JSON.stringify({ MessageId: "ses-message" }), { status: 200 }),
    );
    const api = new AwsSesHttpApi(config, 1_000, client);

    await expect(api.sendRaw("to@example.net", "cmF3")).resolves.toEqual({
      messageId: "ses-message",
    });
  });

  it("includes the configured SES configuration set", async () => {
    let requestBody = "";
    const client = new FakeClient(async (_input, init) => {
      requestBody = typeof init?.body === "string" ? init.body : "";
      return new Response(JSON.stringify({ MessageId: "ses-message" }), { status: 200 });
    });
    const api = new AwsSesHttpApi({ ...config, configurationSet: "fmail-staging" }, 1_000, client);

    await api.sendRaw("to@example.net", "cmF3");

    expect(JSON.parse(requestBody)).toMatchObject({
      ConfigurationSetName: "fmail-staging",
      Destination: { ToAddresses: ["to@example.net"] },
    });
  });

  it("omits the configuration set when it is not configured", async () => {
    let requestBody = "";
    const client = new FakeClient(async (_input, init) => {
      requestBody = typeof init?.body === "string" ? init.body : "";
      return new Response(JSON.stringify({ MessageId: "ses-message" }), { status: 200 });
    });
    const api = new AwsSesHttpApi(config, 1_000, client);

    await api.sendRaw("to@example.net", "cmF3");

    expect(JSON.parse(requestBody)).not.toHaveProperty("ConfigurationSetName");
  });

  it("treats a 404 suppression lookup as not suppressed", async () => {
    const client = new FakeClient(async () => new Response("{}", { status: 404 }));
    const api = new AwsSesHttpApi(config, 1_000, client);

    await expect(api.isSuppressed("user@example.net")).resolves.toBe(false);
  });

  it("treats a 200 suppression lookup as suppressed", async () => {
    const client = new FakeClient(async () => new Response("{}", { status: 200 }));
    const api = new AwsSesHttpApi(config, 1_000, client);

    await expect(api.isSuppressed("user@example.net")).resolves.toBe(true);
  });

  it("throws a typed error with the provider code for a rejected send", async () => {
    const client = new FakeClient(
      async () => new Response(JSON.stringify({ __type: "MessageRejected" }), { status: 400 }),
    );
    const api = new AwsSesHttpApi(config, 1_000, client);

    await expect(api.sendRaw("to@example.net", "cmF3")).rejects.toMatchObject({
      status: 400,
      providerCode: "MessageRejected",
    });
  });

  it("throws a typed error when a successful response has no message ID", async () => {
    const client = new FakeClient(async () => new Response(JSON.stringify({}), { status: 200 }));
    const api = new AwsSesHttpApi(config, 1_000, client);

    await expect(api.sendRaw("to@example.net", "cmF3")).rejects.toMatchObject({
      status: 200,
      providerCode: "MissingMessageId",
    });
  });

  it("does not log the raw provider response body", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const client = new FakeClient(
      async () =>
        new Response(
          JSON.stringify({
            __type: "MessageRejected",
            message: "Rejected synthetic-recipient@example.net",
          }),
          { status: 400 },
        ),
    );
    const api = new AwsSesHttpApi(config, 1_000, client);

    await expect(api.sendRaw("to@example.net", "cmF3")).rejects.toBeInstanceOf(AwsSesApiError);

    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain("synthetic-recipient");
    expect(logged).not.toContain("Rejected synthetic");
  });
});
