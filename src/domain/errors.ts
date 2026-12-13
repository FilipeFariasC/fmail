import type { FmailErrorCode, SendEmailResult } from "./types";

export class FmailValidationError extends Error {
  constructor(
    readonly code: FmailErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "FmailValidationError";
  }
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export class AccessError extends Error {
  constructor(message = "Access authentication failed.") {
    super(message);
    this.name = "AccessError";
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: FmailErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export class MxLookupError extends Error {
  constructor(message = "MX lookup failed.") {
    super(message);
    this.name = "MxLookupError";
  }
}

export class SuppressionLookupError extends Error {
  constructor(message = "Suppression lookup failed.") {
    super(message);
    this.name = "SuppressionLookupError";
  }
}

const SAFE_MESSAGES: Record<FmailErrorCode, string> = {
  VALIDATION_ERROR: "The request is invalid.",
  TEMPLATE_VALIDATION_ERROR: "The template or template data is invalid.",
  TEMPLATE_NOT_FOUND: "The stored template was not found.",
  SENDER_NOT_ALLOWED: "The sender is not allowed.",
  RECIPIENT_NOT_ALLOWED: "The recipient is not allowed.",
  RECIPIENT_SYNTAX: "The recipient address is invalid.",
  MX_LOOKUP_FAILED: "The recipient domain could not be validated.",
  SUPPRESSION_LOOKUP_ERROR: "Suppression validation is unavailable.",
  SUPPRESSED_RECIPIENT: "The recipient is suppressed.",
  PAYLOAD_TOO_LARGE: "The message exceeds the allowed size.",
  UNSUPPORTED_MEDIA_TYPE: "The attachment type is not allowed.",
  QUOTA_EXHAUSTED: "The monthly sending quota is exhausted.",
  PROVIDER_REJECTED: "No provider accepted the message.",
  PROVIDER_UNAVAILABLE: "The provider is unavailable.",
  IDEMPOTENCY_CONFLICT: "The idempotency key was reused with different content.",
  ACCESS_UNAUTHORIZED: "Access authentication failed.",
  NOT_FOUND: "The requested route does not exist.",
  METHOD_NOT_ALLOWED: "The HTTP method is not allowed.",
  CONFIGURATION_ERROR: "The service configuration is invalid.",
  INTERNAL_ERROR: "An internal error occurred.",
};

export function safeErrorMessage(code: FmailErrorCode): string {
  return SAFE_MESSAGES[code];
}

export function errorResult(
  requestId: string,
  code: FmailErrorCode,
  options: { sendId?: string | null; duplicate?: boolean } = {},
): SendEmailResult {
  return {
    sendId: options.sendId ?? null,
    status: "ERROR",
    broker: null,
    errorCode: code,
    requestId,
    duplicate: options.duplicate ?? false,
  };
}
