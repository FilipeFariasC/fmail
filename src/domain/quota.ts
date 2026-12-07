import { ConfigurationError } from "./errors";
import type { Broker } from "./types";

export interface BrokerWeight {
  broker: Broker;
  weight: number;
}

export interface BrokerQuota extends BrokerWeight {
  limit: number;
}

export function allocateQuota(
  activeProviders: readonly BrokerWeight[],
  globalLimit: number,
): BrokerQuota[] {
  if (!Number.isInteger(globalLimit) || globalLimit <= 0) {
    throw new ConfigurationError("MONTHLY_EMAIL_LIMIT must be a positive integer.");
  }
  if (activeProviders.length === 0) {
    throw new ConfigurationError("At least one email provider must be active.");
  }
  if (activeProviders.some(({ weight }) => !Number.isInteger(weight) || weight <= 0)) {
    throw new ConfigurationError("Provider quota weights must be positive integers.");
  }

  const totalWeight = activeProviders.reduce((total, provider) => total + provider.weight, 0);
  const quotas = activeProviders.map((provider) => ({
    ...provider,
    limit: Math.floor((globalLimit * provider.weight) / totalWeight),
  }));

  let remainder = globalLimit - quotas.reduce((total, quota) => total + quota.limit, 0);
  let index = 0;

  while (remainder > 0) {
    const quota = quotas[index % quotas.length];
    if (quota === undefined) {
      throw new ConfigurationError("Unable to allocate the provider quota.");
    }
    quota.limit += 1;
    remainder -= 1;
    index += 1;
  }

  return quotas;
}
