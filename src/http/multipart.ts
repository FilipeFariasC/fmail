import { HttpError } from "../domain/errors";

const OVERHEAD_BYTES = 1_048_576;

export async function parseMultipartSend(
  request: Request,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw new HttpError(400, "VALIDATION_ERROR", "Expected multipart/form-data.");
  }

  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes + OVERHEAD_BYTES) {
    throw new HttpError(413, "PAYLOAD_TOO_LARGE", "The request is too large.");
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new HttpError(400, "VALIDATION_ERROR", "Invalid multipart body.");
  }

  const idempotencyKey = requiredString(form, "idempotencyKey");
  const from = requiredString(form, "from");
  const to = requiredString(form, "to");
  const subject = requiredString(form, "subject");
  const content = requiredString(form, "content");
  const contentTypeValue = requiredString(form, "contentType");
  const fromDisplayName = optionalString(form, "fromDisplayName");
  const attachment = await parseAttachment(form, maxBytes);

  return {
    idempotencyKey,
    from,
    to,
    subject,
    content,
    contentType: contentTypeValue,
    ...(fromDisplayName === undefined ? {} : { fromDisplayName }),
    ...(attachment === undefined ? {} : { attachment }),
  };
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
