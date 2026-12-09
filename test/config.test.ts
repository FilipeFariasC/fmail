import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config";
import type { Env } from "../src/env";

const hashKey = "test-address-hash-key-change-me-123456";

function baseEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    EMAIL_PROVIDER_ORDER: "aws,cloudflare",
    AWS_SES_ENABLED: "true",
    CLOUDFLARE_EMAIL_ENABLED: "false",
    MONTHLY_EMAIL_LIMIT: "300",
    MONTHLY_EMAIL_WARN_THRESHOLD: "270",
    MAX_MESSAGE_BYTES: "20000000",
    RETENTION_MONTHS: "6",
    AWS_SES_REGION: "us-east-1",
    ALLOWED_SENDERS: "sender@example.com",
    HTTP_API_ENABLED: "false",
    AWS_ACCESS_KEY_ID: "access-key",
    AWS_SECRET_ACCESS_KEY: "secret-key",
    ADDRESS_HASH_KEY: hashKey,
    ...overrides,
  };
}

describe("parseConfig", () => {
  it("gives AWS the full quota when Cloudflare is disabled", () => {
    const config = parseConfig(baseEnv());

    expect(config.providers).toEqual([{ broker: "aws-ses", weight: 2, limit: 300 }]);
    expect(config.cloudflare).toBeNull();
    expect(config.aws?.region).toBe("us-east-1");
  });

  it("parses an optional AWS SES configuration set", () => {
    const config = parseConfig(baseEnv({ AWS_SES_CONFIGURATION_SET: " fmail-staging " }));

    expect(config.aws?.configurationSet).toBe("fmail-staging");
  });

  it("splits the quota 2/3 and 1/3 when both providers are enabled", () => {
    const config = parseConfig(
      baseEnv({
        CLOUDFLARE_EMAIL_ENABLED: "true",
        EMAIL: {} as SendEmail,
        CLOUDFLARE_ACCOUNT_ID: "account-id",
        CLOUDFLARE_API_TOKEN: "api-token",
      }),
    );

    expect(config.providers).toEqual([
      { broker: "aws-ses", weight: 2, limit: 200 },
      { broker: "cloudflare-email", weight: 1, limit: 100 },
    ]);
  });

  it("requires Access configuration when HTTP is enabled", () => {
    expect(() => parseConfig(baseEnv({ HTTP_API_ENABLED: "true" }))).toThrow(
      /CLOUDFLARE_ACCESS_ISSUER/,
    );
  });

  it("enables HTTP when Access configuration is present", () => {
    const config = parseConfig(
      baseEnv({
        HTTP_API_ENABLED: "true",
        CLOUDFLARE_ACCESS_ISSUER: "https://team.cloudflareaccess.com/",
        CLOUDFLARE_ACCESS_AUDIENCE: "staging-audience",
      }),
    );

    expect(config.httpEnabled).toBe(true);
    expect(config.access).toEqual({
      issuer: "https://team.cloudflareaccess.com",
      audience: "staging-audience",
    });
  });

  it("allows local HTTP without Access only when the local bypass is explicit", () => {
    const config = parseConfig(
      baseEnv({
        ENVIRONMENT: "local",
        HTTP_API_ENABLED: "true",
        LOCAL_HTTP_AUTH_BYPASS: "true",
      }),
    );

    expect(config.environment).toBe("local");
    expect(config.localHttpAuthBypass).toBe(true);
    expect(config.httpEnabled).toBe(true);
    expect(config.access).toBeNull();
  });

  it("rejects the local HTTP bypass outside the local environment", () => {
    expect(() =>
      parseConfig(
        baseEnv({
          ENVIRONMENT: "staging",
          HTTP_API_ENABLED: "true",
          LOCAL_HTTP_AUTH_BYPASS: "true",
        }),
      ),
    ).toThrow(/LOCAL_HTTP_AUTH_BYPASS is only allowed when ENVIRONMENT=local/);
  });

  it("rejects the local HTTP bypass when HTTP is disabled", () => {
    expect(() =>
      parseConfig(
        baseEnv({
          ENVIRONMENT: "local",
          HTTP_API_ENABLED: "false",
          LOCAL_HTTP_AUTH_BYPASS: "true",
        }),
      ),
    ).toThrow(/LOCAL_HTTP_AUTH_BYPASS requires HTTP_API_ENABLED=true/);
  });

  it("rejects an unknown environment", () => {
    expect(() => parseConfig(baseEnv({ ENVIRONMENT: "development" }))).toThrow(
      /ENVIRONMENT must be local, staging, or production/,
    );
  });

  it("rejects an enabled provider missing from the order", () => {
    expect(() =>
      parseConfig(
        baseEnv({
          EMAIL_PROVIDER_ORDER: "aws",
          CLOUDFLARE_EMAIL_ENABLED: "true",
          EMAIL: {} as SendEmail,
          CLOUDFLARE_ACCOUNT_ID: "account-id",
          CLOUDFLARE_API_TOKEN: "api-token",
        }),
      ),
    ).toThrow(/missing from EMAIL_PROVIDER_ORDER/);
  });

  it("rejects a retention period other than six months", () => {
    expect(() => parseConfig(baseEnv({ RETENTION_MONTHS: "5" }))).toThrow(
      /RETENTION_MONTHS must be 6/,
    );
  });

  it("parses an optional recipient allowlist", () => {
    const config = parseConfig(
      baseEnv({ ALLOWED_RECIPIENTS: "QA@Example.NET, second@example.net" }),
    );

    expect(config.allowedRecipients).toEqual(new Set(["qa@example.net", "second@example.net"]));
  });

  it("leaves the recipient allowlist unset when empty", () => {
    const config = parseConfig(baseEnv({ ALLOWED_RECIPIENTS: "" }));
    expect(config.allowedRecipients).toBeNull();
  });

  it("rejects an invalid recipient allowlist", () => {
    expect(() => parseConfig(baseEnv({ ALLOWED_RECIPIENTS: "not-an-email" }))).toThrow(
      /ALLOWED_RECIPIENTS/,
    );
  });
});
