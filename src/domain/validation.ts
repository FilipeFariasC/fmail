import { z } from "zod";
import { textByteLength } from "./encoding";
import { FmailValidationError } from "./errors";
import { renderTemplate } from "./template";
import { parseStoredTemplateData } from "./template-data";
import { templateNotFoundError, templateValidationError } from "./template-errors";
import type { TemplateRenderer } from "./template-renderer";
import type { TemplateRepository } from "./template-repository";
import type { EmailAttachment, FmailErrorCode, NormalizedEmail, TemplateData } from "./types";

// Control characters are rejected deliberately to prevent header injection.
// eslint-disable-next-line no-control-regex
const controlCharacters = /[\u0000-\u001F\u007F]/;
const mimeTypePattern = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const idempotencyPattern = /^[\x21-\x7E]{16,128}$/;
const templateIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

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
    templateId: z.string().regex(templateIdPattern).optional(),
    templateData: z.unknown().optional(),
    attachment: attachmentSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const hasContent = value.content !== undefined;
    const hasTemplate = value.template !== undefined;
    const hasTemplateId = value.templateId !== undefined;
    const hasTemplateData = value.templateData !== undefined;
    const sourceCount = [hasContent, hasTemplate, hasTemplateId].filter(Boolean).length;

    if (sourceCount !== 1) {
      context.addIssue({
        code: "custom",
        path: ["template"],
        message: "Use exactly one body source: content, template, or templateId.",
      });
      return;
    }
    if ((hasTemplate || hasTemplateId) && !hasTemplateData) {
      context.addIssue({
        code: "custom",
        path: ["templateData"],
        message: "Template data is required with a template or templateId.",
      });
      return;
    }
    if (hasContent && hasTemplateData) {
      context.addIssue({
        code: "custom",
        path: ["templateData"],
        message: "Template data is only valid with a template or templateId.",
      });
      return;
    }
    // An empty direct body keeps the legacy validation behavior; when another
    // source is present the body-source conflict above wins.
    if (value.content === "") {
      context.addIssue({
        code: "custom",
        path: ["content"],
        message: "Content must not be empty.",
      });
    }
  });

type ParsedRequest = {
  request: z.infer<typeof requestSchema>;
  from: string;
  to: string;
};

type BodySource =
  | { kind: "content"; content: string }
  | { kind: "literal"; template: string; data: Record<string, string> }
  | { kind: "stored"; templateId: string; data: TemplateData };

const flatTemplateDataSchema = z.record(z.string(), z.string());

export function normalizeEmail(address: string): string {
  return address.trim().toLowerCase();
}

export function domainFromEmail(address: string): string {
  const parts = normalizeEmail(address).split("@");
  return parts[parts.length - 1] ?? "";
}

export function parseSendEmailRequest(input: unknown, maxBytes: number): NormalizedEmail {
  const parsed = parseRequest(input, maxBytes);
  const body = parseBodySource(parsed.request);

  if (body.kind === "stored") {
    // Stored templates require the asynchronous repository + renderer path.
    throw templateValidationError();
  }

  return buildEmail(parsed, renderSynchronousBody(body, parsed, maxBytes), maxBytes);
}

export async function parseSendEmailRequestWithTemplates(
  input: unknown,
  maxBytes: number,
  templates: TemplateRepository,
  renderer: TemplateRenderer,
): Promise<NormalizedEmail> {
  const parsed = parseRequest(input, maxBytes);
  const body = parseBodySource(parsed.request);
  const content =
    body.kind === "stored"
      ? await renderStoredBody(body, parsed, templates, renderer, maxBytes)
      : renderSynchronousBody(body, parsed, maxBytes);

  return buildEmail(parsed, content, maxBytes);
}

function parseRequest(input: unknown, maxBytes: number): ParsedRequest {
  const parsed = requestSchema.safeParse(input);

  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    if (field === "template" || field === "templateId" || field === "templateData") {
      throw templateValidationError();
    }
    const code: FmailErrorCode = field === "to" ? "RECIPIENT_SYNTAX" : "VALIDATION_ERROR";
    throw new FmailValidationError(code, "The email request is invalid.");
  }

  const request = parsed.data;
  if (request.attachment) {
    validateAttachment(request.attachment, maxBytes);
  }

  return {
    request,
    from: normalizeEmail(request.from),
    to: normalizeEmail(request.to),
  };
}

function parseBodySource(request: z.infer<typeof requestSchema>): BodySource {
  if (request.templateId !== undefined) {
    return {
      kind: "stored",
      templateId: request.templateId,
      data: parseStoredTemplateData(request.templateData),
    };
  }
  if (request.template !== undefined) {
    return {
      kind: "literal",
      template: request.template,
      data: parseFlatTemplateData(request.templateData),
    };
  }
  if (request.content !== undefined) {
    return { kind: "content", content: request.content };
  }
  throw templateValidationError();
}

function parseFlatTemplateData(input: unknown): Record<string, string> {
  const parsed = flatTemplateDataSchema.safeParse(input);
  if (!parsed.success) {
    throw templateValidationError();
  }
  return parsed.data;
}

async function renderStoredBody(
  body: Extract<BodySource, { kind: "stored" }>,
  parsed: ParsedRequest,
  templates: TemplateRepository,
  renderer: TemplateRenderer,
  maxBytes: number,
): Promise<string> {
  const stored = await templates.findById(body.templateId);
  if (!stored) {
    throw templateNotFoundError();
  }
  if (stored.contentType !== parsed.request.contentType) {
    throw templateValidationError();
  }

  validateStoredTemplateInputSize(stored.content, body.data, maxBytes);
  return renderer.render(stored.content, stored.contentType, body.data, maxBytes);
}

function renderSynchronousBody(
  body: Exclude<BodySource, { kind: "stored" }>,
  parsed: ParsedRequest,
  maxBytes: number,
): string {
  if (body.kind === "content") {
    return body.content;
  }

  validateLiteralTemplateInputSize(body.template, body.data, maxBytes);
  return renderTemplate(body.template, body.data, parsed.request.contentType, maxBytes);
}

function buildEmail(parsed: ParsedRequest, content: string, maxBytes: number): NormalizedEmail {
  const request = parsed.request;
  const email: NormalizedEmail = {
    idempotencyKey: request.idempotencyKey,
    from: parsed.from,
    to: parsed.to,
    subject: request.subject,
    content,
    contentType: request.contentType,
    ...(request.fromDisplayName === undefined ? {} : { fromDisplayName: request.fromDisplayName }),
    ...(request.attachment === undefined ? {} : { attachment: request.attachment }),
    fromDomain: domainFromEmail(parsed.from),
    toDomain: domainFromEmail(parsed.to),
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

function validateLiteralTemplateInputSize(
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

function validateStoredTemplateInputSize(content: string, data: unknown, maxBytes: number): void {
  let serialized: string;
  try {
    serialized = JSON.stringify(data);
  } catch {
    throw templateValidationError();
  }

  const bytes = textByteLength(content) + textByteLength(serialized);
  if (bytes > maxBytes) {
    throw new FmailValidationError(
      "PAYLOAD_TOO_LARGE",
      "The template input exceeds the size limit.",
    );
  }
}
