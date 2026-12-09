export class CloudflareApiError extends Error {
  constructor(
    readonly status: number,
    message = "Cloudflare suppression lookup failed.",
  ) {
    super(message);
    this.name = "CloudflareApiError";
  }
}

export interface CloudflareSuppressionApi {
  isSuppressed(address: string): Promise<boolean>;
}

interface SuppressionResponse {
  success?: boolean;
  result?: unknown[];
}

// Invoked as a free function; see the same note in src/mx/doh.ts.
const globalFetch: typeof fetch = (input, init) => fetch(input, init);

export class CloudflareSuppressionHttpApi implements CloudflareSuppressionApi {
  constructor(
    private readonly accountId: string,
    private readonly apiToken: string,
    private readonly timeoutMs = 10_000,
    private readonly fetcher: typeof fetch = globalFetch,
  ) {}

  async isSuppressed(address: string): Promise<boolean> {
    const url = new URL(
      `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/email/sending/suppressions`,
    );
    url.searchParams.set("email", address);
    url.searchParams.set("per_page", "1");

    let response: Response;
    try {
      response = await this.fetcher(url, {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${this.apiToken}`,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new CloudflareApiError(0);
    }

    if (!response.ok) {
      throw new CloudflareApiError(response.status);
    }

    const body: SuppressionResponse = await response.json();
    if (body.success !== true || !Array.isArray(body.result)) {
      throw new CloudflareApiError(response.status, "Cloudflare returned an invalid response.");
    }

    return body.result.length > 0;
  }
}
