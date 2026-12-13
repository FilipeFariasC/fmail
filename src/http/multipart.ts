import { HttpError } from "../domain/errors";

const BODY_OVERHEAD_BYTES = 1_048_576;

export async function parseMultipartSend(
  request: Request,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw new HttpError(400, "VALIDATION_ERROR", "Expected multipart/form-data.");
  }

  const bodyLimit = maxBytes + BODY_OVERHEAD_BYTES;
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > bodyLimit) {
    throw new HttpError(413, "PAYLOAD_TOO_LARGE", "The request is too large.");
  }

  const body = await readBody(request, bodyLimit);
  const headers = new Headers(request.headers);
  // The buffered body has its own length; the original header may be absent or wrong.
  headers.delete("content-length");

  let form: FormData;
  try {
    form = await new Request(request.url, { method: "POST", headers, body }).formData();
  } catch {
    throw new HttpError(400, "VALIDATION_ERROR", "Invalid multipart body.");
  }

  const idempotencyKey = requiredString(form, "idempotencyKey");
  const from = requiredString(form, "from");
  const to = requiredString(form, "to");
  const subject = requiredString(form, "subject");
  const content = optionalString(form, "content");
  const template = optionalString(form, "template");
  const templateId = optionalString(form, "templateId");
  const templateData = parseTemplateData(form);
  // Preserve the pre-template HTTP behavior for an empty direct body part.
  // When another body source is present, the domain reports the conflict.
  if (
    content === "" &&
    template === undefined &&
    templateId === undefined &&
    templateData === undefined
  ) {
    throw new HttpError(400, "VALIDATION_ERROR", "Invalid multipart field: content.");
  }
  const contentTypeValue = requiredString(form, "contentType");
  const fromDisplayName = optionalString(form, "fromDisplayName");
  const attachment = await parseAttachment(form, maxBytes);

  return {
    idempotencyKey,
    from,
    to,
    subject,
    contentType: contentTypeValue,
    ...(content === undefined ? {} : { content }),
    ...(template === undefined ? {} : { template }),
    ...(templateId === undefined ? {} : { templateId }),
    ...(templateData === undefined ? {} : { templateData }),
    ...(fromDisplayName === undefined ? {} : { fromDisplayName }),
    ...(attachment === undefined ? {} : { attachment }),
  };
}

async function readBody(request: Request, limit: number): Promise<Uint8Array> {
  if (request.body === null) {
    throw new HttpError(400, "VALIDATION_ERROR", "Missing multipart body.");
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    for (;;) {
      const result = (await reader.read()) as { done: boolean; value?: unknown };
      if (result.done) {
        break;
      }
      if (!(result.value instanceof Uint8Array)) {
        continue;
      }

      size += result.value.byteLength;
      if (size > limit) {
        // Cancellation is best effort; the size rejection is authoritative.
        await reader.cancel().catch(() => undefined);
        throw new HttpError(413, "PAYLOAD_TOO_LARGE", "The request is too large.");
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function parseAttachment(form: FormData, maxBytes: number): Promise<unknown> {
  const value = form.get("attachment");
  if (value === null) {
    return undefined;
  }
  if (!(value instanceof File)) {
    throw new HttpError(400, "VALIDATION_ERROR", "Attachment must be a file.");
  }
  if (value.size > maxBytes) {
    throw new HttpError(413, "PAYLOAD_TOO_LARGE", "The attachment is too large.");
  }

  return {
    filename: value.name,
    contentType: value.type || "application/octet-stream",
    content: new Uint8Array(await value.arrayBuffer()),
  };
}

function requiredString(form: FormData, name: string): string {
  const value = form.get(name);
  if (typeof value !== "string" || value.length === 0) {
    throw new HttpError(400, "VALIDATION_ERROR", `Missing multipart field: ${name}.`);
  }
  return value;
}

function optionalString(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new HttpError(400, "VALIDATION_ERROR", `Invalid multipart field: ${name}.`);
  }
  return value;
}

// Template data travels as a JSON text part, never as an uploaded file. The
// domain schema still validates that every value is a string.
function parseTemplateData(form: FormData): Record<string, unknown> | undefined {
  const value = form.get("templateData");
  if (value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new HttpError(
      400,
      "TEMPLATE_VALIDATION_ERROR",
      "Template data must be a text field containing JSON.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new HttpError(400, "TEMPLATE_VALIDATION_ERROR", "Template data must be valid JSON.");
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "TEMPLATE_VALIDATION_ERROR", "Template data must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}
