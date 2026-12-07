import { WorkerEntrypoint } from "cloudflare:workers";
import { createContainer } from "./app/container";
import { ConfigurationError, errorResult } from "./domain/errors";
import type { SendEmailResult } from "./domain/types";
import type { Env } from "./env";
import { handleHttp } from "./http/handler";
import { jsonError } from "./http/response";
import { runRetention } from "./retention";

export default class FmailWorker extends WorkerEntrypoint<Env> {
  async sendEmail(input: unknown): Promise<SendEmailResult> {
    const requestId = crypto.randomUUID();
    try {
      const app = createContainer(this.env);
      return await app.emailService.send(
        input,
        { kind: "internal", identityHmac: null },
        requestId,
      );
    } catch (error) {
      const code = error instanceof ConfigurationError ? "CONFIGURATION_ERROR" : "INTERNAL_ERROR";
      console.error("fmail_rpc_error", { requestId, code });
      return errorResult(requestId, code);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const requestId = crypto.randomUUID();
    try {
      const app = createContainer(this.env);
      return await handleHttp(request, app);
    } catch (error) {
      const code = error instanceof ConfigurationError ? "CONFIGURATION_ERROR" : "INTERNAL_ERROR";
      console.error("fmail_worker_error", { requestId, code });
      return jsonError(500, code, requestId);
    }
  }

  scheduled(_controller: ScheduledController): void {
    try {
      const app = createContainer(this.env);
      this.ctx.waitUntil(
        runRetention(app.repository).catch((error: unknown) => {
          console.error("fmail_retention_error", {
            code: "RETENTION_FAILED",
            message: error instanceof Error ? error.name : "UnknownError",
          });
        }),
      );
    } catch (error) {
      console.error("fmail_retention_config_error", {
        code: error instanceof ConfigurationError ? "CONFIGURATION_ERROR" : "INTERNAL_ERROR",
      });
    }
  }
}
