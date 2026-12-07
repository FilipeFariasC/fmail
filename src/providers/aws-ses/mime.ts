import { createMimeMessage } from "mimetext/browser";
import { bytesToBase64, utf8Bytes } from "../../domain/encoding";
import type { NormalizedEmail } from "../../domain/types";

export function buildRawMime(email: NormalizedEmail): Uint8Array {
  const message = createMimeMessage();

  message.setSender(
    email.fromDisplayName ? { name: email.fromDisplayName, addr: email.from } : email.from,
  );
  message.setRecipient(email.to);
  message.setSubject(email.subject);
  message.addMessage({
    contentType: email.contentType,
    data: bytesToBase64(utf8Bytes(email.content)),
    encoding: "base64",
  });

  if (email.attachment) {
    message.addAttachment({
      filename: email.attachment.filename,
      contentType: email.attachment.contentType,
      data: bytesToBase64(email.attachment.content),
      encoding: "base64",
    });
  }

  return utf8Bytes(message.asRaw());
}
