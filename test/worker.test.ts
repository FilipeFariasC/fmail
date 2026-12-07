import { env } from "cloudflare:workers";
import { createExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import FmailWorker from "../src/index";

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
});
