import { MxLookupError } from "../domain/errors";
import type { MxResolver } from "./resolver";

interface DnsAnswer {
  type: number;
}

interface DnsResponse {
  Status: number;
  Answer?: DnsAnswer[];
}

const MX_RECORD_TYPE = 15;
const NO_ERROR = 0;
const NXDOMAIN = 3;

// Call the global fetch as a free function. Passing the native fetch around
// and invoking it through another object throws "Illegal invocation" in Workers.
const globalFetch: typeof fetch = (input, init) => fetch(input, init);

export class DohMxResolver implements MxResolver {
  constructor(
    private readonly endpoint = "https://cloudflare-dns.com/dns-query",
    private readonly timeoutMs = 30_000,
    private readonly fetcher: typeof fetch = globalFetch,
  ) {}

  async hasMx(domain: string): Promise<boolean> {
    const url = new URL(this.endpoint);
    url.searchParams.set("name", domain);
    url.searchParams.set("type", "MX");

    let response: Response;
    try {
      response = await this.fetcher(url, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new MxLookupError(error instanceof Error ? error.message : "MX request failed.");
    }

    if (!response.ok) {
      throw new MxLookupError(`MX resolver returned HTTP ${response.status}.`);
    }

    const data: DnsResponse = await response.json();
    if (data.Status === NXDOMAIN) {
      return false;
    }
    if (data.Status !== NO_ERROR) {
      throw new MxLookupError(`MX resolver returned DNS status ${data.Status}.`);
    }

    return data.Answer?.some((answer) => answer.type === MX_RECORD_TYPE) ?? false;
  }
}
