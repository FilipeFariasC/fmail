import { ConfigurationError } from "./errors";
import { utf8Bytes } from "./encoding";
import type { NormalizedEmail } from "./types";

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export class Hasher {
  private keyPromise: Promise<CryptoKey> | null = null;

  constructor(private readonly secret: string) {
    if (secret.length < 32) {
      throw new ConfigurationError("ADDRESS_HASH_KEY must be at least 32 characters.");
    }
  }

  async hmac(value: string): Promise<string> {
    const signature = await crypto.subtle.sign("HMAC", await this.key(), utf8Bytes(value));
    return toHex(signature);
  }

  async sha256(value: Uint8Array): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", value);
    return toHex(digest);
  }

  async requestHash(email: NormalizedEmail): Promise<string> {
    const attachment = email.attachment
      ? {
          filename: email.attachment.filename,
          contentType: email.attachment.contentType,
          size: email.attachment.content.byteLength,
          digest: await this.sha256(email.attachment.content),
        }
      : null;

    const material = JSON.stringify({
      from: email.from,
      fromDisplayName: email.fromDisplayName ?? null,
      to: email.to,
      subject: email.subject,
      content: email.content,
      contentType: email.contentType,
      attachment,
    });

    return this.hmac(material);
  }

  private key(): Promise<CryptoKey> {
    this.keyPromise ??= crypto.subtle.importKey(
      "raw",
      encoder.encode(this.secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );

    return this.keyPromise;
  }
}
