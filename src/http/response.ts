import { safeErrorMessage } from "../domain/errors";
import type { FmailErrorCode, SendEmailResult } from "../domain/types";

export function toHttpResponse(result: SendEmailResult): Response {
  if (result.status === "SENT") {
    return json(result, 200);
  }
  if (result.status === "PENDING") {
    return json(result, 202);
  }

  const code = result.errorCode ?? "INTERNAL_ERROR";
  return jsonError(statusFor(code), code, result.requestId);
}

export function jsonError(status: number, code: FmailErrorCode, requestId: string): Response {
  return json(
    {
      error: {
        code,
        message: safeErrorMessage(code),
        requestId,
      },
    },
    status,
  );
}

function statusFor(code: FmailErrorCode): number {
  switch (code) {
    case "TEMPLATE_VALIDATION_ERROR":
      return 400;
    case "ACCESS_UNAUTHORIZED":
      return 401;
    case "SENDER_NOT_ALLOWED":
    case "RECIPIENT_NOT_ALLOWED":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "METHOD_NOT_ALLOWED":
      return 405;
    case "IDEMPOTENCY_CONFLICT":
      return 409;
    case "PAYLOAD_TOO_LARGE":
      return 413;
    case "QUOTA_EXHAUSTED":
      return 429;
    case "CONFIGURATION_ERROR":
    case "INTERNAL_ERROR":
      return 500;
    case "PROVIDER_REJECTED":
    case "PROVIDER_UNAVAILABLE":
      return 503;
    default:
      return 422;
  }
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
