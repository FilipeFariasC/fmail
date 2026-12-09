export interface FmailEnv {
  DB: D1Database;
  EMAIL?: SendEmail;

  EMAIL_PROVIDER_ORDER?: string;
  AWS_SES_ENABLED?: string;
  CLOUDFLARE_EMAIL_ENABLED?: string;
  AWS_QUOTA_WEIGHT?: string;
  CLOUDFLARE_QUOTA_WEIGHT?: string;
  MONTHLY_EMAIL_LIMIT?: string;
  MONTHLY_EMAIL_WARN_THRESHOLD?: string;
  MAX_MESSAGE_BYTES?: string;
  RETENTION_MONTHS?: string;
  AWS_SES_REGION?: string;
  AWS_SES_CONFIGURATION_SET?: string;
  ALLOWED_SENDERS?: string;
  ALLOWED_RECIPIENTS?: string;
  HTTP_API_ENABLED?: string;
  ENVIRONMENT?: string;
  LOCAL_HTTP_AUTH_BYPASS?: string;

  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  AWS_SESSION_TOKEN?: string;
  ADDRESS_HASH_KEY?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_ACCESS_AUDIENCE?: string;
  CLOUDFLARE_ACCESS_ISSUER?: string;
}

export type Env = FmailEnv;

declare global {
  namespace Cloudflare {
    interface Env extends FmailEnv {}
  }
}
