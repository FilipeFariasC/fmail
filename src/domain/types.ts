export type Broker = "aws-ses" | "cloudflare-email";

export type SendStatus = "PENDING" | "SENT" | "FAILED" | "UNKNOWN" | "ERROR";

export type SourceKind = "internal" | "http";

export type ContentType = "text/plain" | "text/html";

export type ReservationState = "HELD" | "CONSUMED" | "RELEASED";

export type AttemptStatus = "ACCEPTED" | "REJECTED" | "AMBIGUOUS";

export type FmailErrorCode =
  | "VALIDATION_ERROR"
  | "TEMPLATE_VALIDATION_ERROR"
  | "TEMPLATE_NOT_FOUND"
  | "SENDER_NOT_ALLOWED"
  | "RECIPIENT_NOT_ALLOWED"
  | "RECIPIENT_SYNTAX"
  | "MX_LOOKUP_FAILED"
  | "SUPPRESSION_LOOKUP_ERROR"
  | "SUPPRESSED_RECIPIENT"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "QUOTA_EXHAUSTED"
  | "PROVIDER_REJECTED"
  | "PROVIDER_UNAVAILABLE"
  | "IDEMPOTENCY_CONFLICT"
  | "ACCESS_UNAUTHORIZED"
  | "NOT_FOUND"
  | "METHOD_NOT_ALLOWED"
  | "CONFIGURATION_ERROR"
  | "INTERNAL_ERROR";

export interface EmailAttachment {
  filename: string;
  contentType: string;
  content: Uint8Array;
}

export interface SendEmailRequest {
  idempotencyKey: string;
  from: string;
  fromDisplayName?: string;
  to: string;
  subject: string;
  content: string;
  contentType: ContentType;
  attachment?: EmailAttachment;
}

// Alternative body source. `templateData` is always required with a template,
// even when the template contains no placeholders.
export interface TemplateSendEmailRequest extends Omit<SendEmailRequest, "content"> {
  template: string;
  templateData: Record<string, string>;
}

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type TemplateData = Record<string, JsonValue>;

// Stored Liquid templates are admin-managed D1 records. Callers supply only the
// ID and structured data; the rendered body is derived inside FMail.
export interface StoredTemplateSendEmailRequest extends Omit<SendEmailRequest, "content"> {
  templateId: string;
  templateData: TemplateData;
}

export type SendEmailInput =
  SendEmailRequest | TemplateSendEmailRequest | StoredTemplateSendEmailRequest;

export interface StoredTemplate {
  templateId: string;
  content: string;
  contentType: ContentType;
  createdAt: string;
  updatedAt: string;
}

export interface NormalizedEmail extends SendEmailRequest {
  fromDomain: string;
  toDomain: string;
}

export interface RequestSource {
  kind: SourceKind;
  identityHmac: string | null;
}

export interface SendEmailResult {
  sendId: string | null;
  status: SendStatus;
  broker: Broker | null;
  providerMessageId?: string;
  errorCode?: FmailErrorCode;
  requestId: string;
  duplicate: boolean;
}

export interface SendRecord {
  sendId: string;
  idempotencyKeyHmac: string;
  requestHash: string;
  sourceKind: SourceKind;
  sourceIdentityHmac: string | null;
  senderAddressHmac: string;
  senderDomain: string;
  recipientAddressHmac: string;
  recipientDomain: string;
  contentType: ContentType;
  status: SendStatus;
  broker: Broker | null;
  providerMessageId: string | null;
  errorCode: FmailErrorCode | null;
  quotaPeriod: string;
  quotaBroker: Broker | null;
  reservationState: ReservationState;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export type ProviderResult =
  | { kind: "accepted"; messageId: string }
  | { kind: "rejected"; code: FmailErrorCode }
  | { kind: "ambiguous"; code: FmailErrorCode };

export interface ProviderAttempt {
  sendId: string;
  broker: Broker;
  attemptNumber: number;
  status: AttemptStatus;
  errorCode: FmailErrorCode | null;
  startedAt: string;
  finishedAt: string;
}
