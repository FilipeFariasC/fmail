import type { AppConfig } from "../config";
import type { Env } from "../env";
import { AwsSesHttpApi } from "../providers/aws-ses/api";
import { AwsSesProvider } from "../providers/aws-ses/provider";
import { CloudflareSuppressionHttpApi } from "../providers/cloudflare-email/api";
import { CloudflareEmailProvider } from "../providers/cloudflare-email/provider";
import type { EmailProvider } from "../providers/types";

export function createProviders(_env: Env, config: AppConfig): EmailProvider[] {
  return config.providers.map(({ broker }) => {
    if (broker === "aws-ses") {
      if (!config.aws) {
        throw new Error("AWS SES configuration is missing.");
      }
      return new AwsSesProvider(new AwsSesHttpApi(config.aws));
    }

    if (!config.cloudflare) {
      throw new Error("Cloudflare Email Service configuration is missing.");
    }
    return new CloudflareEmailProvider(
      config.cloudflare.email,
      new CloudflareSuppressionHttpApi(config.cloudflare.accountId, config.cloudflare.apiToken),
    );
  });
}
