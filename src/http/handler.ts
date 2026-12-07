import type { AppConfig } from "../config";
import { AccessError, FmailValidationError, HttpError } from "../domain/errors";
import type { Hasher } from "../domain/hash";
import type { IdGenerator } from "../domain/id";
import type { EmailService } from "../app/email-service";
import { parseMultipartSend } from "./multipart";
import { jsonError, toHttpResponse } from "./response";
import type { AccessVerifier } from "./access";

export interface HttpDependencies {
  config: AppConfig;
  emailService: Pick<EmailService, "send">;
  accessVerifier: AccessVerifier | null;
  hasher: Hasher;
  ids: IdGenerator;
}

export async function handleHttp(
  request: Request,
  dependencies: HttpDependencies,
): Promise<Response> {
  const requestId = dependencies.ids.newId();

  if (!dependencies.config.httpEnabled) {
    return jsonError(404, "NOT_FOUND", requestId);
  }

  const url = new URL(request.url);
  if (url.pathname !== "/send") {
    return jsonError(404, "NOT_FOUND", requestId);
  }
  if (request.method !== "POST") {
    return jsonError(405, "METHOD_NOT_ALLOWED", requestId);
  }
  if (dependencies.accessVerifier === null) {
    return jsonError(500, "CONFIGURATION_ERROR", requestId);
  }

  try {
    const subject = await dependencies.accessVerifier.verify(request);
    const identityHmac = await dependencies.hasher.hmac(subject);
    const input = await parseMultipartSend(request, dependencies.config.maxMessageBytes);
    const result = await dependencies.emailService.send(
      input,
      { kind: "http", identityHmac },
      requestId,
    );
    return toHttpResponse(result);
  } catch (error) {
    if (error instanceof AccessError) {
      return jsonError(401, "ACCESS_UNAUTHORIZED", requestId);
    }
    if (error instanceof HttpError) {
      return jsonError(error.status, error.code, requestId);
    }
    if (error instanceof FmailValidationError) {
      return jsonError(422, error.code, requestId);
    }

    console.error("fmail_http_error", {
      requestId,
      code: "INTERNAL_ERROR",
    });
    return jsonError(500, "INTERNAL_ERROR", requestId);
  }
}
