import { describe, expect, it } from "vitest";
import type { FmailErrorCode, SendEmailResult } from "../src/domain/types";
import { toHttpResponse } from "../src/http/response";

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
    ["ERROR", "CONFIGURATION_ERROR", 500],
    ["FAILED", "PROVIDER_REJECTED", 503],
  ] as const)("maps %s/%s to %i", (status, code, expected) => {
    expect(toHttpResponse(result(status, code)).status).toBe(expected);
  });

  it("does not echo request content in an error body", async () => {
    const response = toHttpResponse(result("ERROR", "VALIDATION_ERROR"));
    const body = await response.text();

    expect(body).not.toContain("recipient@");
    expect(body).toContain("VALIDATION_ERROR");
  });
});
