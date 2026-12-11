import type { NormalizedEmail, ProviderResult } from "../../domain/types";
import type { EmailProvider } from "../types";
import type { CloudflareSuppressionApi } from "./api";

const rejectedCodes = new Set([
  "E_VALIDATION_ERROR",
  "E_FIELD_MISSING",
  "E_TOO_MANY_RECIPIENTS",
  "E_TOO_MANY_ATTACHMENTS",
  "E_SENDER_NOT_VERIFIED",
  "E_SENDER_DOMAIN_NOT_AVAILABLE",
  "E_SENDER_DOMAIN_NOT_CONFIGURED",
  "E_EMAIL_SENDING_NOT_READY",
  "E_RECIPIENT_NOT_ALLOWED",
  "E_RECIPIENT_PLAN_RESTRICTED",
  "E_RECIPIENT_SUPPRESSED",
  "E_CONTENT_TOO_LARGE",
  "E_RATE_LIMIT_EXCEEDED",
  "E_DAILY_LIMIT_EXCEEDED",
  "E_ACCOUNT_SUSPENDED",
  "E_HEADER_NOT_ALLOWED",
  "E_HEADER_USE_API_FIELD",
  "E_HEADER_VALUE_INVALID",
  "E_HEADER_VALUE_TOO_LONG",
  "E_HEADER_NAME_INVALID",
  "E_HEADERS_TOO_LARGE",
  "E_HEADERS_TOO_MANY",
]);

export class CloudflareEmailProvider implements EmailProvider {
  readonly broker = "cloudflare-email" as const;

  constructor(
    private readonly binding: SendEmail,
    private readonly suppressionApi: CloudflareSuppressionApi,
  ) {}

  async send(email: NormalizedEmail): Promise<ProviderResult> {
    const message: EmailMessageBuilder = {
      to: email.to,
      from: email.fromDisplayName ? { email: email.from, name: email.fromDisplayName } : email.from,
      subject: email.subject,
      ...(email.contentType === "text/html" ? { html: email.content } : { text: email.content }),
      ...(email.attachment
        ? {
            attachments: [
              {
                disposition: "attachment",
                filename: email.attachment.filename,
                type: email.attachment.contentType,
                content: email.attachment.content,
              },
            ],
          }
        : {}),
    };

    try {
      const result = await this.binding.send(message);
      return { kind: "accepted", messageId: result.messageId };
    } catch (error) {
      const code = errorCode(error);
      const result: ProviderResult =
        code !== null && rejectedCodes.has(code)
          ? { kind: "rejected", code: "PROVIDER_REJECTED" }
          : { kind: "ambiguous", code: "PROVIDER_UNAVAILABLE" };
      console.error("fmail_cloudflare_email_error", { code: result.code });
      return result;
    }
  }

  async checkSuppression(address: string): Promise<boolean> {
    return this.suppressionApi.isSuppressed(address);
  }
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}
