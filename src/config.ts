import { z } from "zod";
import { ConfigurationError } from "./domain/errors";
import { allocateQuota, type BrokerQuota } from "./domain/quota";
import type { Broker } from "./domain/types";
import { normalizeEmail } from "./domain/validation";
import type { Env } from "./env";

export interface AwsConfig {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  configurationSet?: string;
}

export interface CloudflareConfig {
  accountId: string;
  apiToken: string;
  email: SendEmail;
}

export interface AccessConfig {
  issuer: string;
  audience: string;
}

export type Environment = "local" | "staging" | "production";

export interface AppConfig {
  environment: Environment;
  localHttpAuthBypass: boolean;
  providers: BrokerQuota[];
  providerOrder: Broker[];
  globalLimit: number;
  warnThreshold: number;
  maxMessageBytes: number;
  retentionMonths: 6;
  hashKey: string;
  allowedSenders: ReadonlySet<string>;
  allowedRecipients: ReadonlySet<string> | null;
  aws: AwsConfig | null;
  cloudflare: CloudflareConfig | null;
  httpEnabled: boolean;
  access: AccessConfig | null;
}

export function parseConfig(env: Env): AppConfig {
  const environment = parseEnvironment(env.ENVIRONMENT);
  const localHttpAuthBypass = parseBoolean(
    env.LOCAL_HTTP_AUTH_BYPASS,
    false,
    "LOCAL_HTTP_AUTH_BYPASS",
  );
  const providerOrder = parseProviderOrder(env.EMAIL_PROVIDER_ORDER ?? "aws,cloudflare");
  const awsEnabled = parseBoolean(env.AWS_SES_ENABLED, true, "AWS_SES_ENABLED");
  const cloudflareEnabled = parseBoolean(
    env.CLOUDFLARE_EMAIL_ENABLED,
    false,
    "CLOUDFLARE_EMAIL_ENABLED",
  );
  const enabledBrokers = new Set<Broker>();

  if (awsEnabled) {
    enabledBrokers.add("aws-ses");
  }
  if (cloudflareEnabled) {
    enabledBrokers.add("cloudflare-email");
  }

  if (enabledBrokers.size === 0) {
    throw new ConfigurationError("At least one email provider must be enabled.");
  }

  for (const broker of enabledBrokers) {
    if (!providerOrder.includes(broker)) {
      throw new ConfigurationError(
        `Enabled provider ${broker} is missing from EMAIL_PROVIDER_ORDER.`,
      );
    }
  }

  const globalLimit = parseInteger(env.MONTHLY_EMAIL_LIMIT, 300, "MONTHLY_EMAIL_LIMIT", 1);
  const warnThreshold = parseInteger(
    env.MONTHLY_EMAIL_WARN_THRESHOLD,
    Math.floor(globalLimit * 0.9),
    "MONTHLY_EMAIL_WARN_THRESHOLD",
    1,
  );
  if (warnThreshold >= globalLimit) {
    throw new ConfigurationError("MONTHLY_EMAIL_WARN_THRESHOLD must be below MONTHLY_EMAIL_LIMIT.");
  }

  const maxMessageBytes = parseInteger(env.MAX_MESSAGE_BYTES, 20_000_000, "MAX_MESSAGE_BYTES", 1);
  if (maxMessageBytes > 20_000_000) {
    throw new ConfigurationError("MAX_MESSAGE_BYTES must not exceed 20 MB.");
  }

  const retentionMonths = parseInteger(env.RETENTION_MONTHS, 6, "RETENTION_MONTHS", 1);
  if (retentionMonths !== 6) {
    throw new ConfigurationError("RETENTION_MONTHS must be 6.");
  }

  const hashKey = required(env.ADDRESS_HASH_KEY, "ADDRESS_HASH_KEY");
  if (hashKey.length < 32) {
    throw new ConfigurationError("ADDRESS_HASH_KEY must be at least 32 characters.");
  }

  const allowedSenders = parseAllowedSenders(env.ALLOWED_SENDERS);
  const allowedRecipients = parseOptionalAllowedRecipients(env.ALLOWED_RECIPIENTS);
  const httpEnabled = parseBoolean(env.HTTP_API_ENABLED, false, "HTTP_API_ENABLED");

  if (localHttpAuthBypass && environment !== "local") {
    throw new ConfigurationError("LOCAL_HTTP_AUTH_BYPASS is only allowed when ENVIRONMENT=local.");
  }
  if (localHttpAuthBypass && !httpEnabled) {
    throw new ConfigurationError("LOCAL_HTTP_AUTH_BYPASS requires HTTP_API_ENABLED=true.");
  }

  const access = httpEnabled && !localHttpAuthBypass ? parseAccessConfig(env) : null;
  const weights = {
    "aws-ses": parseInteger(env.AWS_QUOTA_WEIGHT, 2, "AWS_QUOTA_WEIGHT", 1),
    "cloudflare-email": parseInteger(env.CLOUDFLARE_QUOTA_WEIGHT, 1, "CLOUDFLARE_QUOTA_WEIGHT", 1),
  };

  const activeWeights = providerOrder
    .filter((broker) => enabledBrokers.has(broker))
    .map((broker) => ({ broker, weight: weights[broker] }));
  const providers = allocateQuota(activeWeights, globalLimit);

  const aws = awsEnabled ? parseAwsConfig(env) : null;
  const cloudflare = cloudflareEnabled ? parseCloudflareConfig(env) : null;

  return {
    environment,
    localHttpAuthBypass,
    providers,
    providerOrder,
    globalLimit,
    warnThreshold,
    maxMessageBytes,
    retentionMonths: 6,
    hashKey,
    allowedSenders,
    allowedRecipients,
    aws,
    cloudflare,
    httpEnabled,
    access,
  };
}

function parseEnvironment(value: string | undefined): Environment {
  if (value === undefined || value.trim() === "") {
    // Missing environment means a deployed profile, so default to the safest value.
    return "production";
  }

  const environment = value.trim();
  if (environment === "local" || environment === "staging" || environment === "production") {
    return environment;
  }

  throw new ConfigurationError("ENVIRONMENT must be local, staging, or production.");
}

function parseProviderOrder(value: string): Broker[] {
  const order = value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map(normalizeBroker);

  if (order.length === 0) {
    throw new ConfigurationError("EMAIL_PROVIDER_ORDER must not be empty.");
  }
  if (order.some((entry) => entry === null)) {
    throw new ConfigurationError("EMAIL_PROVIDER_ORDER contains an unknown provider.");
  }
  const brokers = order as Broker[];
  if (new Set(brokers).size !== brokers.length) {
    throw new ConfigurationError("EMAIL_PROVIDER_ORDER contains duplicate providers.");
  }

  return brokers;
}

function parseAwsConfig(env: Env): AwsConfig {
  const configurationSet = env.AWS_SES_CONFIGURATION_SET?.trim();

  return {
    region: required(env.AWS_SES_REGION, "AWS_SES_REGION"),
    accessKeyId: required(env.AWS_ACCESS_KEY_ID, "AWS_ACCESS_KEY_ID"),
    secretAccessKey: required(env.AWS_SECRET_ACCESS_KEY, "AWS_SECRET_ACCESS_KEY"),
    ...(env.AWS_SESSION_TOKEN ? { sessionToken: env.AWS_SESSION_TOKEN } : {}),
    ...(configurationSet ? { configurationSet } : {}),
  };
}

function parseCloudflareConfig(env: Env): CloudflareConfig {
  if (!env.EMAIL) {
    throw new ConfigurationError(
      "The EMAIL binding is required when Cloudflare Email Service is enabled.",
    );
  }

  return {
    accountId: required(env.CLOUDFLARE_ACCOUNT_ID, "CLOUDFLARE_ACCOUNT_ID"),
    apiToken: required(env.CLOUDFLARE_API_TOKEN, "CLOUDFLARE_API_TOKEN"),
    email: env.EMAIL,
  };
}

function parseAccessConfig(env: Env): AccessConfig {
  const issuer = required(env.CLOUDFLARE_ACCESS_ISSUER, "CLOUDFLARE_ACCESS_ISSUER");

  return {
    issuer: issuer.replace(/\/+$/, ""),
    audience: required(env.CLOUDFLARE_ACCESS_AUDIENCE, "CLOUDFLARE_ACCESS_AUDIENCE"),
  };
}

function parseAllowedSenders(value: string | undefined): ReadonlySet<string> {
  const senders = required(value, "ALLOWED_SENDERS")
    .split(",")
    .map((entry) => normalizeEmail(entry))
    .filter(Boolean);

  if (senders.length === 0) {
    throw new ConfigurationError("ALLOWED_SENDERS must contain at least one address.");
  }

  validateAddresses(senders, "ALLOWED_SENDERS");
  return new Set(senders);
}

function parseOptionalAllowedRecipients(value: string | undefined): ReadonlySet<string> | null {
  if (value === undefined || value.trim() === "") {
    return null;
  }

  const recipients = value
    .split(",")
    .map((entry) => normalizeEmail(entry))
    .filter(Boolean);

  validateAddresses(recipients, "ALLOWED_RECIPIENTS");
  return new Set(recipients);
}

function validateAddresses(addresses: readonly string[], name: string): void {
  for (const address of addresses) {
    if (!z.string().email().safeParse(address).success) {
      throw new ConfigurationError(`${name} contains an invalid address: ${address}.`);
    }
  }
}

function parseBoolean(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined) {
    return fallback;
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  throw new ConfigurationError(`${name} must be exactly "true" or "false".`);
}

function parseInteger(
  value: string | undefined,
  fallback: number,
  name: string,
  minimum: number,
): number {
  if (value === undefined) {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new ConfigurationError(`${name} must be an integer greater than or equal to ${minimum}.`);
  }
  return parsed;
}

function required(value: string | undefined, name: string): string {
  if (value === undefined || value.trim() === "") {
    throw new ConfigurationError(`${name} is required.`);
  }
  return value.trim();
}

function normalizeBroker(value: string): Broker | null {
  if (value === "aws" || value === "aws-ses") {
    return "aws-ses";
  }
  if (value === "cloudflare" || value === "cloudflare-email") {
    return "cloudflare-email";
  }
  return null;
}
