import { parseConfig, type AppConfig } from "../config";
import { systemClock } from "../domain/clock";
import { Hasher } from "../domain/hash";
import { cryptoIdGenerator, type IdGenerator } from "../domain/id";
import type { Env } from "../env";
import { CloudflareAccessVerifier, LocalAccessVerifier, type AccessVerifier } from "../http/access";
import { DohMxResolver } from "../mx/doh";
import { D1SendRepository } from "../storage/d1-repository";
import { D1TemplateRepository } from "../storage/d1-template-repository";
import type { SendRepository } from "../storage/repository";
import { LiquidTemplateRenderer } from "../templates/liquid-renderer";
import { EmailService } from "./email-service";
import { createProviders } from "./providers";

export interface AppContainer {
  config: AppConfig;
  emailService: EmailService;
  repository: SendRepository;
  accessVerifier: AccessVerifier | null;
  hasher: Hasher;
  ids: IdGenerator;
}

export function createContainer(env: Env): AppContainer {
  const config = parseConfig(env);
  const hasher = new Hasher(config.hashKey);
  const repository = new D1SendRepository(env.DB);
  const templates = new D1TemplateRepository(env.DB);
  const providers = createProviders(env, config);
  const emailService = new EmailService({
    config,
    repository,
    templates,
    templateRenderer: new LiquidTemplateRenderer(),
    providers,
    hasher,
    mxResolver: new DohMxResolver(),
    clock: systemClock,
    ids: cryptoIdGenerator,
  });
  const accessVerifier = createAccessVerifier(config);

  return {
    config,
    emailService,
    repository,
    accessVerifier,
    hasher,
    ids: cryptoIdGenerator,
  };
}

function createAccessVerifier(config: AppConfig): AccessVerifier | null {
  if (!config.httpEnabled) {
    return null;
  }
  if (config.localHttpAuthBypass) {
    return new LocalAccessVerifier();
  }
  return config.access ? new CloudflareAccessVerifier(config.access) : null;
}
