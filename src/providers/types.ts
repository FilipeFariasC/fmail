import type { Broker, NormalizedEmail, ProviderResult } from "../domain/types";

export interface EmailProvider {
  readonly broker: Broker;
  send(email: NormalizedEmail): Promise<ProviderResult>;
  checkSuppression(address: string): Promise<boolean>;
}
