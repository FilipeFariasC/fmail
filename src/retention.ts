import type { SendRepository } from "./storage/repository";

export async function runRetention(repository: SendRepository, now = new Date()): Promise<number> {
  const deleted = await repository.deleteExpired(now.toISOString());
  console.log("fmail_retention_deleted", { deleted });
  return deleted;
}
