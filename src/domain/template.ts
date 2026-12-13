import { textByteLength } from "./encoding";
import { FmailValidationError } from "./errors";
import type { ContentType } from "./types";

const placeholderName = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Practical email templates use a few dozen placeholders. This cap keeps a
// pathological template from spending disproportionate CPU and memory while
// staying far above real usage.
const MAX_PLACEHOLDERS = 10_000;

// Render a literal template with flat, string-valued data. Any `{{...}}` that
// is not an exact, known placeholder fails the request: unresolved or
// unsupported expressions must never reach a provider. The output limit is
// enforced while building, so repeated placeholders cannot amplify memory or
// CPU before the aggregate message check runs.
export function renderTemplate(
  template: string,
  data: Readonly<Record<string, string>>,
  contentType: ContentType,
  maxOutputBytes: number,
): string {
  const parts: string[] = [];
  let outputBytes = 0;
  let placeholders = 0;
  let cursor = 0;

  const append = (chunk: string): void => {
    outputBytes += textByteLength(chunk);
    if (outputBytes > maxOutputBytes) {
      throw new FmailValidationError(
        "PAYLOAD_TOO_LARGE",
        "The rendered message exceeds the size limit.",
      );
    }
    parts.push(chunk);
  };

  for (;;) {
    const start = template.indexOf("{{", cursor);
    if (start === -1) {
      append(template.slice(cursor));
      break;
    }

    append(template.slice(cursor, start));
    const end = template.indexOf("}}", start + 2);
    if (end === -1) {
      throw invalidTemplate();
    }

    placeholders += 1;
    if (placeholders > MAX_PLACEHOLDERS) {
      throw new FmailValidationError(
        "PAYLOAD_TOO_LARGE",
        "The template has too many placeholders.",
      );
    }

    const name = template.slice(start + 2, end);
    if (!placeholderName.test(name) || !Object.hasOwn(data, name)) {
      throw invalidTemplate();
    }

    const value = data[name];
    if (typeof value !== "string") {
      throw invalidTemplate();
    }

    append(contentType === "text/html" ? escapeHtml(value) : value);
    cursor = end + 2;
  }

  if (outputBytes === 0) {
    throw invalidTemplate();
  }
  return parts.join("");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function invalidTemplate(): FmailValidationError {
  return new FmailValidationError(
    "TEMPLATE_VALIDATION_ERROR",
    "The template or template data is invalid.",
  );
}
