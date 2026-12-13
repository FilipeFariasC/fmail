import { safeErrorMessage } from "../domain/errors";
import type { FmailErrorCode, SendEmailResult } from "../domain/types";

// Type and instance URIs use the reserved .example domain as stable, opaque
// identifiers. They are intentionally not dereferenceable (RFC 9457, 3.1.1).
const problemTypeBase = "https://fmail.example/problems/";
const problemInstanceBase = "https://fmail.example/requests/";

// Stable titles derive from the HTTP status phrase, so they do not change
// between occurrences of the same problem type (RFC 9457, 3.1.3).
const statusTitles: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  413: "Content Too Large",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
  503: "Service Unavailable",
};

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
  const problem = {
    type: `${problemTypeBase}${code}`,
    title: statusTitles[status] ?? "Error",
    status,
    detail: safeErrorMessage(code),
    instance: `${problemInstanceBase}${encodeURIComponent(requestId)}`,
    // Extension members retained from the previous error contract.
    code,
    requestId,
  };

  return new Response(JSON.stringify(problem), {
    status,
    headers: {
      "content-type": "application/problem+json",
      "cache-control": "no-store",
    },
  });
}

function statusFor(code: FmailErrorCode): number {
  switch (code) {
    case "TEMPLATE_VALIDATION_ERROR":
      return 400;
    case "TEMPLATE_NOT_FOUND":
      return 404;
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
