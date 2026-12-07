import { describe, expect, it } from "vitest";
import { FmailValidationError } from "../src/domain/errors";
import { parseSendEmailRequest } from "../src/domain/validation";
import { validInput } from "./helpers";

describe("parseSendEmailRequest", () => {
  it("normalizes a valid HTML request", () => {
    const result = parseSendEmailRequest(
      validInput({
        from: " Sender@Example.COM ",
        to: "Recipient@Example.NET",
      }),
      20_000_000,
    );

    expect(result.from).toBe("sender@example.com");
    expect(result.to).toBe("recipient@example.net");
    expect(result.fromDomain).toBe("example.com");
    expect(result.toDomain).toBe("example.net");
    expect(result.contentType).toBe("text/html");
  });

  it("rejects an invalid recipient with the recipient code", () => {
    expect(() =>
      parseSendEmailRequest(validInput({ to: "not-an-email" }), 20_000_000),
    ).toThrowError(expect.objectContaining({ code: "RECIPIENT_SYNTAX" }));
  });

  it("rejects CR/LF in the subject", () => {
    expect(() =>
      parseSendEmailRequest(
        validInput({ subject: "Hello\r\nBcc: attacker@example.net" }),
        20_000_000,
      ),
    ).toThrowError(FmailValidationError);
  });

  it("rejects executable attachments", () => {
    expect(() =>
      parseSendEmailRequest(
        validInput({
          attachment: {
            filename: "payload.exe",
            contentType: "application/octet-stream",
            content: new Uint8Array([1, 2, 3]),
          },
        }),
        20_000_000,
      ),
    ).toThrowError(expect.objectContaining({ code: "UNSUPPORTED_MEDIA_TYPE" }));
  });

  it("rejects unsafe attachment filenames", () => {
    expect(() =>
      parseSendEmailRequest(
        validInput({
          attachment: {
            filename: 'note".txt',
            contentType: "text/plain",
            content: new Uint8Array([1, 2, 3]),
          },
        }),
        20_000_000,
      ),
    ).toThrowError(FmailValidationError);
  });

  it("enforces the total message size", () => {
    expect(() => parseSendEmailRequest(validInput({ content: "12345678901" }), 10)).toThrowError(
      expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }),
    );
  });

  it("accepts ArrayBuffer attachment content", () => {
    const result = parseSendEmailRequest(
      {
        ...validInput(),
        attachment: {
          filename: "note.txt",
          contentType: "text/plain",
          content: new Uint8Array([1, 2, 3]).buffer,
        },
      },
      20_000_000,
    );

    expect(result.attachment?.content).toEqual(new Uint8Array([1, 2, 3]));
  });
});
