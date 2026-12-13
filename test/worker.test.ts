import { env } from "cloudflare:workers";
import { createExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import FmailWorker from "../src/index";
import { validTemplateInput } from "./helpers";

describe("FMail Worker", () => {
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
});
