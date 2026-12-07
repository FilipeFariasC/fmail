import { parseConfig, type AppConfig } from "../config";
import { systemClock } from "../domain/clock";
import { Hasher } from "../domain/hash";
import { cryptoIdGenerator, type IdGenerator } from "../domain/id";
import type { Env } from "../env";
import { CloudflareAccessVerifier, type AccessVerifier } from "../http/access";
import { DohMxResolver } from "../mx/doh";
import { D1SendRepository } from "../storage/d1-repository";
import type { SendRepository } from "../storage/repository";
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
  const providers = createProviders(env, config);
  const emailService = new EmailService({
    config,
    repository,
    providers,
    hasher,
    mxResolver: new DohMxResolver(),
    clock: systemClock,
    ids: cryptoIdGenerator,
  });
  const accessVerifier =
    config.httpEnabled && config.access ? new CloudflareAccessVerifier(config.access) : null;

  return {
    config,
    emailService,
    repository,
    accessVerifier,
    hasher,
    ids: cryptoIdGenerator,
  };
}
