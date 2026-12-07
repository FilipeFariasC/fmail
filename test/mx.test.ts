import { describe, expect, it } from "vitest";
import { MxLookupError } from "../src/domain/errors";
import { DohMxResolver } from "../src/mx/doh";

function resolverWith(body: unknown, status = 200): DohMxResolver {
  const fetcher = async (): Promise<Response> =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/dns-json" },
    });
  return new DohMxResolver("https://dns.example/query", 1_000, fetcher);
}

describe("DohMxResolver", () => {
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
});
