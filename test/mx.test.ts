import { afterEach, describe, expect, it, vi } from "vitest";
import { MxLookupError } from "../src/domain/errors";
import { DohMxResolver } from "../src/mx/doh";
import { receiverCheckedFetch } from "./helpers";

function resolverWith(body: unknown, status = 200): DohMxResolver {
  const fetcher = async (): Promise<Response> =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/dns-json" },
    });
  return new DohMxResolver("https://dns.example/query", 1_000, fetcher);
}

describe("DohMxResolver", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("accepts a domain with an MX record", async () => {
    const resolver = resolverWith({
      Status: 0,
      Answer: [{ type: 15, data: "10 mail.example.net." }],
    });

    await expect(resolver.hasMx("example.net")).resolves.toBe(true);
  });

  it("rejects a domain without MX records", async () => {
    const resolver = resolverWith({ Status: 0, Answer: [] });
    await expect(resolver.hasMx("example.net")).resolves.toBe(false);
  });

  it("rejects NXDOMAIN", async () => {
    const resolver = resolverWith({ Status: 3 });
    await expect(resolver.hasMx("missing.example")).resolves.toBe(false);
  });

  it("fails closed on a DNS resolver error", async () => {
    const resolver = resolverWith({ Status: 2 });
    await expect(resolver.hasMx("example.net")).rejects.toBeInstanceOf(MxLookupError);
  });

  it("fails closed on an HTTP error", async () => {
    const resolver = resolverWith({}, 500);
    await expect(resolver.hasMx("example.net")).rejects.toBeInstanceOf(MxLookupError);
  });

  it("uses the default global fetch without an invalid receiver", async () => {
    const captured = receiverCheckedFetch(
      () =>
        new Response(JSON.stringify({ Status: 0, Answer: [{ type: 15 }] }), {
          status: 200,
          headers: { "content-type": "application/dns-json" },
        }),
    );
    vi.stubGlobal("fetch", captured.fetch);

    const resolver = new DohMxResolver("https://dns.example/query", 1_000);

    await expect(resolver.hasMx("example.net")).resolves.toBe(true);
    expect(captured.calls).toHaveLength(1);

    const [call] = captured.calls;
    expect(call).toBeDefined();
    const url = new URL(call!.url);
    expect(url.origin).toBe("https://dns.example");
    expect(url.pathname).toBe("/query");
    expect(url.searchParams.get("name")).toBe("example.net");
    expect(url.searchParams.get("type")).toBe("MX");
    expect(call!.init?.headers).toEqual({ accept: "application/dns-json" });
    expect(call!.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("fails closed when the default fetcher rejects", async () => {
    const captured = receiverCheckedFetch(() => {
      throw new Error("network unavailable");
    });
    vi.stubGlobal("fetch", captured.fetch);

    const resolver = new DohMxResolver("https://dns.example/query", 1_000);

    await expect(resolver.hasMx("example.net")).rejects.toBeInstanceOf(MxLookupError);
  });
});
