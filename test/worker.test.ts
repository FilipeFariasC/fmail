import { env } from "cloudflare:workers";
import { createExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import FmailWorker from "../src/index";
import { resetDatabase } from "./database";
import { validStoredTemplateInput, validTemplateInput } from "./helpers";

describe("FMail Worker", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("keeps the HTTP interface disabled by default", async () => {
    const worker = new FmailWorker(createExecutionContext(), env);
    const response = await worker.fetch(
      new Request("https://example.com/send", {
        method: "POST",
      }),
    );

    expect(response.status).toBe(404);
  });

  it("accepts template fields over RPC and validates them in the domain", async () => {
    const worker = new FmailWorker(createExecutionContext(), env);
    const result = await worker.sendEmail(validTemplateInput({ template: "Hello {{missing}}" }));

    expect(result.status).toBe("ERROR");
    expect(result.errorCode).toBe("TEMPLATE_VALIDATION_ERROR");
    expect(result.sendId).toBeNull();
  });

  it("resolves a stored template over RPC before rendering", async () => {
    await env.DB.prepare(
      `INSERT INTO stored_templates
        (template_id, content, content_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(
        "rpc-welcome",
        "Hello {{missing}}",
        "text/plain",
        "2026-12-13T00:00:00.000Z",
        "2026-12-13T00:00:00.000Z",
      )
      .run();
    const worker = new FmailWorker(createExecutionContext(), env);
    const result = await worker.sendEmail(
      validStoredTemplateInput({
        templateId: "rpc-welcome",
        templateData: { name: "Ada" },
        contentType: "text/plain",
      }),
    );

    expect(result.status).toBe("ERROR");
    expect(result.errorCode).toBe("TEMPLATE_VALIDATION_ERROR");
    expect(result.sendId).toBeNull();
  });

  it("returns TEMPLATE_NOT_FOUND over RPC for an unknown stored template", async () => {
    const worker = new FmailWorker(createExecutionContext(), env);
    const result = await worker.sendEmail(
      validStoredTemplateInput({ templateId: "missing-template" }),
    );

    expect(result.status).toBe("ERROR");
    expect(result.errorCode).toBe("TEMPLATE_NOT_FOUND");
    expect(result.sendId).toBeNull();
  });
});
