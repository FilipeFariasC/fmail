import { describe, expect, it } from "vitest";
import { AccessError } from "../src/domain/errors";
import { Hasher } from "../src/domain/hash";
import { LocalAccessVerifier } from "../src/http/access";
import { handleHttp } from "../src/http/handler";
import { SequentialIds, serviceConfig } from "./helpers";

const hashKey = "test-address-hash-key-change-me-123456";

function form(): FormData {
  const data = new FormData();
  data.set("idempotencyKey", "idempotency-key-123456");
  data.set("from", "sender@example.com");
  data.set("to", "recipient@example.net");
  data.set("subject", "Hello");
  data.set("content", "Hello world");
  data.set("contentType", "text/plain");
  return data;
}

function templateForm(): FormData {
  const data = form();
  data.delete("content");
  data.set("template", "Hello {{name}}");
  data.set("templateData", JSON.stringify({ name: "Ada" }));
  return data;
}

function storedTemplateForm(): FormData {
  const data = form();
  data.delete("content");
  data.set("templateId", "welcome");
  data.set("templateData", JSON.stringify({ user: { name: "Ada" }, items: [1, 2] }));
  return data;
}

describe("handleHttp", () => {
  it("fails closed when HTTP is disabled", async () => {
    const response = await handleHttp(
      new Request("https://example.com/send", { method: "POST", body: form() }),
      {
        config: serviceConfig({ httpEnabled: false }),
        emailService: { send: async () => Promise.reject(new Error("must not be called")) },
        accessVerifier: null,
        hasher: new Hasher(hashKey),
        ids: new SequentialIds(),
      },
    );

    expect(response.status).toBe(404);
  });

  it("rejects an unauthenticated request when HTTP is enabled", async () => {
    const response = await handleHttp(
      new Request("https://example.com/send", { method: "POST", body: form() }),
      {
        config: serviceConfig({
          httpEnabled: true,
          access: { issuer: "https://test.cloudflareaccess.com", audience: "test" },
        }),
        emailService: { send: async () => Promise.reject(new Error("must not be called")) },
        accessVerifier: { verify: async () => Promise.reject(new AccessError()) },
        hasher: new Hasher(hashKey),
        ids: new SequentialIds(),
      },
    );

    expect(response.status).toBe(401);
  });

  it("accepts requests without a JWT through the local bypass verifier", async () => {
    let called = false;
    const response = await handleHttp(
      new Request("https://example.com/send", { method: "POST", body: form() }),
      {
        config: serviceConfig({
          environment: "local",
          httpEnabled: true,
          localHttpAuthBypass: true,
        }),
        emailService: {
          send: async (_input, _source, requestId = "request-1") => {
            called = true;
            return {
              sendId: "send-1",
              status: "SENT",
              broker: "aws-ses",
              requestId,
              duplicate: false,
            };
          },
        },
        accessVerifier: new LocalAccessVerifier(),
        hasher: new Hasher(hashKey),
        ids: new SequentialIds(),
      },
    );

    expect(response.status).toBe(200);
    expect(called).toBe(true);
  });

  it("passes template fields to the email service", async () => {
    let input: unknown = null;
    const response = await handleHttp(
      new Request("https://example.com/send", { method: "POST", body: templateForm() }),
      {
        config: serviceConfig({
          environment: "local",
          httpEnabled: true,
          localHttpAuthBypass: true,
        }),
        emailService: {
          send: async (value, _source, requestId = "request-1") => {
            input = value;
            return {
              sendId: "send-1",
              status: "SENT",
              broker: "aws-ses",
              requestId,
              duplicate: false,
            };
          },
        },
        accessVerifier: new LocalAccessVerifier(),
        hasher: new Hasher(hashKey),
        ids: new SequentialIds(),
      },
    );

    expect(response.status).toBe(200);
    expect(input).toMatchObject({
      template: "Hello {{name}}",
      templateData: { name: "Ada" },
    });
    expect(input).not.toHaveProperty("content");
  });

  it("maps template validation errors to 400", async () => {
    const response = await handleHttp(
      new Request("https://example.com/send", { method: "POST", body: templateForm() }),
      {
        config: serviceConfig({
          environment: "local",
          httpEnabled: true,
          localHttpAuthBypass: true,
        }),
        emailService: {
          send: async (_input, _source, requestId = "request-1") => ({
            sendId: null,
            status: "ERROR",
            broker: null,
            errorCode: "TEMPLATE_VALIDATION_ERROR",
            requestId,
            duplicate: false,
          }),
        },
        accessVerifier: new LocalAccessVerifier(),
        hasher: new Hasher(hashKey),
        ids: new SequentialIds(),
      },
    );

    expect(response.status).toBe(400);
  });

  it("passes stored template fields to the email service", async () => {
    let input: unknown = null;
    const response = await handleHttp(
      new Request("https://example.com/send", { method: "POST", body: storedTemplateForm() }),
      {
        config: serviceConfig({
          environment: "local",
          httpEnabled: true,
          localHttpAuthBypass: true,
        }),
        emailService: {
          send: async (value, _source, requestId = "request-1") => {
            input = value;
            return {
              sendId: "send-1",
              status: "SENT",
              broker: "aws-ses",
              requestId,
              duplicate: false,
            };
          },
        },
        accessVerifier: new LocalAccessVerifier(),
        hasher: new Hasher(hashKey),
        ids: new SequentialIds(),
      },
    );

    expect(response.status).toBe(200);
    expect(input).toMatchObject({
      templateId: "welcome",
      templateData: { user: { name: "Ada" }, items: [1, 2] },
    });
    expect(input).not.toHaveProperty("content");
    expect(input).not.toHaveProperty("template");
  });

  it("maps template not found errors to 404", async () => {
    const response = await handleHttp(
      new Request("https://example.com/send", { method: "POST", body: storedTemplateForm() }),
      {
        config: serviceConfig({
          environment: "local",
          httpEnabled: true,
          localHttpAuthBypass: true,
        }),
        emailService: {
          send: async (_input, _source, requestId = "request-1") => ({
            sendId: null,
            status: "ERROR",
            broker: null,
            errorCode: "TEMPLATE_NOT_FOUND",
            requestId,
            duplicate: false,
          }),
        },
        accessVerifier: new LocalAccessVerifier(),
        hasher: new Hasher(hashKey),
        ids: new SequentialIds(),
      },
    );

    expect(response.status).toBe(404);
  });

  it("passes the Access identity hash and returns a successful result", async () => {
    let identityHmac: string | null = null;
    const response = await handleHttp(
      new Request("https://example.com/send", { method: "POST", body: form() }),
      {
        config: serviceConfig({
          httpEnabled: true,
          access: { issuer: "https://test.cloudflareaccess.com", audience: "test" },
        }),
        emailService: {
          send: async (_input, source, requestId = "request-1") => {
            identityHmac = source.identityHmac;
            return {
              sendId: "send-1",
              status: "SENT",
              broker: "aws-ses",
              requestId,
              duplicate: false,
            };
          },
        },
        accessVerifier: { verify: async () => "user-1" },
        hasher: new Hasher(hashKey),
        ids: new SequentialIds(),
      },
    );

    expect(response.status).toBe(200);
    expect(identityHmac).not.toBeNull();
    expect(identityHmac).not.toBe("user-1");
  });
});
