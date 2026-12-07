import { describe, expect, it } from "vitest";
import {
  CloudflareApiError,
  CloudflareSuppressionHttpApi,
} from "../src/providers/cloudflare-email/api";

function apiWith(body: unknown, status = 200): CloudflareSuppressionHttpApi {
  const fetcher = async (): Promise<Response> =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  return new CloudflareSuppressionHttpApi("account-id", "api-token", 1_000, fetcher);
}

describe("CloudflareSuppressionHttpApi", () => {
  it("finds a suppressed recipient", async () => {
    const api = apiWith({ success: true, result: [{ email: "user@example.net" }] });
    await expect(api.isSuppressed("user@example.net")).resolves.toBe(true);
  });

  it("returns clear when no suppression matches", async () => {
    const api = apiWith({ success: true, result: [] });
    await expect(api.isSuppressed("user@example.net")).resolves.toBe(false);
  });

  it("fails closed on an API error", async () => {
    const api = apiWith({ success: false }, 500);
    await expect(api.isSuppressed("user@example.net")).rejects.toBeInstanceOf(CloudflareApiError);
  });

  it("fails closed on an invalid response", async () => {
    const api = apiWith({ success: true, result: "not-an-array" });
    await expect(api.isSuppressed("user@example.net")).rejects.toBeInstanceOf(CloudflareApiError);
  });
});
