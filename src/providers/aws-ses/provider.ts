import { bytesToBase64 } from "../../domain/encoding";
import type { NormalizedEmail, ProviderResult } from "../../domain/types";
import type { EmailProvider } from "../types";
import { AwsSesApiError, type AwsSesApi } from "./api";
import { buildRawMime } from "./mime";

const SES_MAX_MESSAGE_BYTES = 10_000_000;

export class AwsSesProvider implements EmailProvider {
  readonly broker = "aws-ses" as const;

  constructor(private readonly api: AwsSesApi) {}

  async send(email: NormalizedEmail): Promise<ProviderResult> {
    const raw = buildRawMime(email);
    if (raw.byteLength > SES_MAX_MESSAGE_BYTES) {
      return { kind: "rejected", code: "PAYLOAD_TOO_LARGE" };
    }

    try {
      const result = await this.api.sendRaw(email.to, bytesToBase64(raw));
      return { kind: "accepted", messageId: result.messageId };
    } catch (error) {
      return mapAwsError(error);
    }
  }

  async checkSuppression(address: string): Promise<boolean> {
    return this.api.isSuppressed(address);
  }
}

function mapAwsError(error: unknown): ProviderResult {
  if (!(error instanceof AwsSesApiError)) {
    return { kind: "ambiguous", code: "PROVIDER_UNAVAILABLE" };
  }

  // A 2xx without a usable MessageId means SES may have accepted the message;
  // never treat it as a definite rejection that could trigger fallback delivery.
  const acceptanceUnknown =
    error.status === 0 || error.status >= 500 || (error.status >= 200 && error.status < 300);
  if (acceptanceUnknown) {
    return { kind: "ambiguous", code: "PROVIDER_UNAVAILABLE" };
  }

  return { kind: "rejected", code: "PROVIDER_REJECTED" };
}
