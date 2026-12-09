import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CloudflareApiError,
  CloudflareSuppressionHttpApi,
} from "../src/providers/cloudflare-email/api";
import { receiverCheckedFetch } from "./helpers";

function apiWith(body: unknown, status = 200): CloudflareSuppressionHttpApi {
  const fetcher = async (): Promise<Response> =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  return new CloudflareSuppressionHttpApi("account-id", "api-token", 1_000, fetcher);
}

describe("CloudflareSuppressionHttpApi", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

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

  it("uses the default global fetch without an invalid receiver", async () => {
    const captured = receiverCheckedFetch(
      () =>
        new Response(JSON.stringify({ success: true, result: [{ email: "user@example.net" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", captured.fetch);

    const api = new CloudflareSuppressionHttpApi("account-id", "api-token", 1_000);

    await expect(api.isSuppressed("user@example.net")).resolves.toBe(true);
    expect(captured.calls).toHaveLength(1);

    const [call] = captured.calls;
    expect(call).toBeDefined();
    const url = new URL(call!.url);
    expect(url.origin).toBe("https://api.cloudflare.com");
    expect(url.pathname).toBe("/client/v4/accounts/account-id/email/sending/suppressions");
    expect(url.searchParams.get("email")).toBe("user@example.net");
    expect(url.searchParams.get("per_page")).toBe("1");
    expect(call!.init?.headers).toEqual({
      accept: "application/json",
      authorization: "Bearer api-token",
    });
  });
});
