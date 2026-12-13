import { FmailValidationError } from "./errors";

export function templateValidationError(
  message = "The template or template data is invalid.",
): FmailValidationError {
  return new FmailValidationError("TEMPLATE_VALIDATION_ERROR", message);
}

export function templateNotFoundError(): FmailValidationError {
  return new FmailValidationError("TEMPLATE_NOT_FOUND", "The stored template was not found.");
}
