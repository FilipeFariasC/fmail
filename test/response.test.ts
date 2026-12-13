import { describe, expect, it } from "vitest";
import type { FmailErrorCode, SendEmailResult } from "../src/domain/types";
import { jsonError, toHttpResponse } from "../src/http/response";

function result(status: SendEmailResult["status"], errorCode?: FmailErrorCode): SendEmailResult {
  return {
    sendId: "send-1",
    status,
    broker: status === "SENT" ? "aws-ses" : null,
    ...(errorCode ? { errorCode } : {}),
    requestId: "request-1",
    duplicate: false,
  };
}

describe("toHttpResponse", () => {
  it.each([
    ["SENT", undefined, 200],
    ["PENDING", undefined, 202],
    ["ERROR", "QUOTA_EXHAUSTED", 429],
    ["ERROR", "IDEMPOTENCY_CONFLICT", 409],
    ["ERROR", "ACCESS_UNAUTHORIZED", 401],
    ["ERROR", "SENDER_NOT_ALLOWED", 403],
    ["ERROR", "RECIPIENT_NOT_ALLOWED", 403],
    ["ERROR", "PAYLOAD_TOO_LARGE", 413],
    ["ERROR", "TEMPLATE_VALIDATION_ERROR", 400],
    ["ERROR", "TEMPLATE_NOT_FOUND", 404],
    ["ERROR", "CONFIGURATION_ERROR", 500],
    ["FAILED", "PROVIDER_REJECTED", 503],
  ] as const)("maps %s/%s to %i", (status, code, expected) => {
    expect(toHttpResponse(result(status, code)).status).toBe(expected);
  });

  it("keeps success responses as plain JSON", async () => {
    const response = toHttpResponse(result("SENT"));

    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("content-type")).not.toContain("problem+json");
  });

  it("emits RFC 9457 problem details for errors", async () => {
    const response = toHttpResponse(result("ERROR", "VALIDATION_ERROR"));

    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      type: "https://fmail.example/problems/VALIDATION_ERROR",
      title: "Unprocessable Content",
      status: 422,
      detail: "The request is invalid.",
      instance: "https://fmail.example/requests/request-1",
      code: "VALIDATION_ERROR",
      requestId: "request-1",
    });
  });

  it("jsonError keeps the status member equal to the HTTP status", async () => {
    const response = jsonError(404, "NOT_FOUND", "request-1");
    const body = await response.json<{ status: number; title: string; type: string }>();

    expect(response.status).toBe(404);
    expect(body.status).toBe(response.status);
    expect(body.title).toBe("Not Found");
    expect(body.type).toBe("https://fmail.example/problems/NOT_FOUND");
  });

  it("does not echo request content in an error body", async () => {
    const response = toHttpResponse(result("ERROR", "VALIDATION_ERROR"));
    const body = await response.text();

    expect(body).not.toContain("recipient@");
    expect(body).toContain("VALIDATION_ERROR");
  });
});
