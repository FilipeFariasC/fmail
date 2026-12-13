import { z } from "zod";
import { textByteLength } from "./encoding";
import { FmailValidationError } from "./errors";
import { renderTemplate } from "./template";
import type { EmailAttachment, FmailErrorCode, NormalizedEmail } from "./types";

// Control characters are rejected deliberately to prevent header injection.
// eslint-disable-next-line no-control-regex
const controlCharacters = /[\u0000-\u001F\u007F]/;
const mimeTypePattern = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const idempotencyPattern = /^[\x21-\x7E]{16,128}$/;

const blockedExtensions = new Set([
  "bat",
  "cmd",
  "com",
  "dll",
  "exe",
  "htm",
  "html",
  "hta",
  "jar",
  "js",
  "mjs",
  "msi",
  "ps1",
  "scr",
  "sh",
  "svg",
  "vbs",
]);

const blockedMimeTypes = new Set([
  "application/javascript",
  "application/x-dosexec",
  "application/x-msdownload",
  "application/x-sh",
  "application/xhtml+xml",
  "image/svg+xml",
  "text/html",
  "text/javascript",
  "text/x-shellscript",
]);

const attachmentSchema = z
  .object({
    filename: z
      .string()
      .min(1)
      .max(255)
      .refine((value) => !controlCharacters.test(value), "Filename contains control characters.")
      .refine((value) => !value.includes("/") && !value.includes("\\"), "Filename contains a path.")
      .refine((value) => !/[";<>]/.test(value), "Filename contains unsafe characters.")
      .refine((value) => !value.includes(".."), "Filename contains a traversal sequence."),
    contentType: z.string().regex(mimeTypePattern),
    content: z.union([z.instanceof(ArrayBuffer), z.instanceof(Uint8Array)]),
  })
  .strict()
  .transform((attachment): EmailAttachment => ({
    filename: attachment.filename,
    contentType: attachment.contentType.toLowerCase(),
    content:
      attachment.content instanceof Uint8Array
        ? attachment.content
        : new Uint8Array(attachment.content),
  }));

const requestSchema = z
  .object({
    idempotencyKey: z.string().regex(idempotencyPattern),
    from: z.string().trim().max(320).email(),
    fromDisplayName: z
      .string()
      .min(1)
      .max(128)
      .refine(
        (value) => !controlCharacters.test(value),
        "Display name contains control characters.",
      )
      .optional(),
    to: z.string().trim().max(320).email(),
    subject: z
      .string()
      .min(1)
      .max(255)
      .refine((value) => !controlCharacters.test(value), "Subject contains control characters."),
    content: z.string().optional(),
    contentType: z.enum(["text/plain", "text/html"]),
    template: z.string().min(1).optional(),
    templateData: z.unknown().optional(),
    attachment: attachmentSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const hasContent = value.content !== undefined;
    const hasTemplate = value.template !== undefined;
    const hasTemplateData = value.templateData !== undefined;

    if (hasContent && (hasTemplate || hasTemplateData)) {
      context.addIssue({
        code: "custom",
        path: ["template"],
        message: "Use content or template with templateData, not both.",
      });
      return;
    }
    if (!hasContent && !hasTemplate) {
      context.addIssue({
        code: "custom",
        path: ["template"],
        message: "A body source is required.",
      });
      return;
    }
    if (hasTemplate && !hasTemplateData) {
      context.addIssue({
        code: "custom",
        path: ["templateData"],
        message: "Template data is required with a template.",
      });
      return;
    }
    // An empty direct body keeps the legacy validation behavior; when a
    // template is also present the body-source conflict above wins.
    if (value.content === "") {
      context.addIssue({
        code: "custom",
        path: ["content"],
        message: "Content must not be empty.",
      });
    }
  });

const templateDataSchema = z.record(z.string(), z.string());

// Kept separate so any malformed shape, including a non-object root, maps to
// the template error code instead of the generic validation code.
function parseTemplateData(input: unknown): Record<string, string> {
  const parsed = templateDataSchema.safeParse(input);
  if (!parsed.success) {
    throw templateError();
  }
  return parsed.data;
}

export function normalizeEmail(address: string): string {
  return address.trim().toLowerCase();
}

export function domainFromEmail(address: string): string {
  const parts = normalizeEmail(address).split("@");
  return parts[parts.length - 1] ?? "";
}

export function parseSendEmailRequest(input: unknown, maxBytes: number): NormalizedEmail {
  const parsed = requestSchema.safeParse(input);

  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    if (field === "template" || field === "templateData") {
      throw templateError();
    }
    const code: FmailErrorCode = field === "to" ? "RECIPIENT_SYNTAX" : "VALIDATION_ERROR";
    throw new FmailValidationError(code, "The email request is invalid.");
  }

  const request = parsed.data;
  const from = normalizeEmail(request.from);
  const to = normalizeEmail(request.to);

  if (request.attachment) {
    validateAttachment(request.attachment, maxBytes);
  }

  let content: string;
  if (request.template !== undefined) {
    const templateData = parseTemplateData(request.templateData);
    validateTemplateInputSize(request.template, templateData, maxBytes);
    content = renderTemplate(request.template, templateData, request.contentType, maxBytes);
  } else if (request.content !== undefined) {
    content = request.content;
  } else {
    throw templateError();
  }

  const email: NormalizedEmail = {
    idempotencyKey: request.idempotencyKey,
    from,
    to,
    subject: request.subject,
    content,
    contentType: request.contentType,
    ...(request.fromDisplayName === undefined ? {} : { fromDisplayName: request.fromDisplayName }),
    ...(request.attachment === undefined ? {} : { attachment: request.attachment }),
    fromDomain: domainFromEmail(from),
    toDomain: domainFromEmail(to),
  };

  validateTotalSize(email, maxBytes);
  return email;
}

function validateAttachment(attachment: EmailAttachment, maxBytes: number): void {
  if (attachment.content.byteLength > maxBytes) {
    throw new FmailValidationError("PAYLOAD_TOO_LARGE", "The attachment exceeds the size limit.");
  }

  const extension = attachment.filename.split(".").pop()?.toLowerCase();
  if (
    (extension !== undefined && blockedExtensions.has(extension)) ||
    blockedMimeTypes.has(attachment.contentType)
  ) {
    throw new FmailValidationError("UNSUPPORTED_MEDIA_TYPE", "The attachment type is not allowed.");
  }
}

function validateTotalSize(request: NormalizedEmail, maxBytes: number): void {
  const textBytes =
    textByteLength(request.from) +
    textByteLength(request.to) +
    textByteLength(request.fromDisplayName ?? "") +
    textByteLength(request.subject) +
    textByteLength(request.content);
  const attachmentBytes = request.attachment?.content.byteLength ?? 0;

  if (textBytes + attachmentBytes > maxBytes) {
    throw new FmailValidationError("PAYLOAD_TOO_LARGE", "The message exceeds the size limit.");
  }
}

function validateTemplateInputSize(
  template: string,
  templateData: Record<string, string>,
  maxBytes: number,
): void {
  const bytes = textByteLength(template) + textByteLength(JSON.stringify(templateData));
  if (bytes > maxBytes) {
    throw new FmailValidationError(
      "PAYLOAD_TOO_LARGE",
      "The template input exceeds the size limit.",
    );
  }
}

function templateError(): FmailValidationError {
  return new FmailValidationError(
    "TEMPLATE_VALIDATION_ERROR",
    "The template or template data is invalid.",
  );
}
