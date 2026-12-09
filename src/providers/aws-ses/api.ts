import { AwsClient } from "aws4fetch";
import type { AwsConfig } from "../../config";

export class AwsSesApiError extends Error {
  constructor(
    readonly status: number,
    readonly providerCode: string,
  ) {
    super(`AWS SES request failed with status ${status}.`);
    this.name = "AwsSesApiError";
  }
}

export interface AwsSesApi {
  sendRaw(to: string, rawBase64: string): Promise<{ messageId: string }>;
  isSuppressed(address: string): Promise<boolean>;
}

export interface AwsHttpClient {
  fetch(input: string | URL, init?: RequestInit): Promise<Response>;
}

export class AwsSesHttpApi implements AwsSesApi {
  private readonly client: AwsHttpClient;
  private readonly endpoint: string;
  private readonly configurationSet: string | null;

  constructor(
    config: AwsConfig,
    private readonly timeoutMs = 10_000,
    client?: AwsHttpClient,
  ) {
    this.client =
      client ??
      new AwsClient({
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}),
        service: "ses",
        region: config.region,
      });
    this.endpoint = `https://email.${config.region}.amazonaws.com`;
    this.configurationSet = config.configurationSet?.trim() || null;
  }

  async sendRaw(to: string, rawBase64: string): Promise<{ messageId: string }> {
    const response = await this.request("/v2/email/outbound-emails", {
      method: "POST",
      body: JSON.stringify({
        ...(this.configurationSet ? { ConfigurationSetName: this.configurationSet } : {}),
        Destination: { ToAddresses: [to] },
        Content: { Raw: { Data: rawBase64 } },
      }),
    });

    const body: { MessageId?: string } = await response.json();
    if (!body.MessageId) {
      throw new AwsSesApiError(response.status, "MissingMessageId");
    }
    return { messageId: body.MessageId };
  }

  async isSuppressed(address: string): Promise<boolean> {
    const response = await this.request(
      `/v2/email/suppression/addresses/${encodeURIComponent(address)}`,
      { method: "GET" },
      [404],
    );

    if (response.status === 404) {
      return false;
    }

    return true;
  }

  private async request(
    path: string,
    init: RequestInit,
    allowedStatuses: readonly number[] = [],
  ): Promise<Response> {
    let response: Response;
    try {
      response = await this.client.fetch(`${this.endpoint}${path}`, {
        ...init,
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          ...init.headers,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new AwsSesApiError(0, error instanceof Error ? error.name : "NetworkError");
    }

    if (!response.ok && !allowedStatuses.includes(response.status)) {
      const providerCode = await readProviderCode(response);
      console.warn("fmail_aws_ses_error", {
        status: response.status,
        providerCode,
        providerRequestId: response.headers.get("x-amzn-requestid") ?? null,
      });
      throw new AwsSesApiError(response.status, providerCode);
    }

    return response;
  }
}

async function readProviderCode(response: Response): Promise<string> {
  try {
    const body: { __type?: string; code?: string } = await response.json();
    return (body.__type ?? body.code ?? "Unknown").split("#").pop() ?? "Unknown";
  } catch {
    return "Unknown";
  }
}
