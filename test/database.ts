import { env } from "cloudflare:workers";
import schema from "../migrations/0001_initial.sql?raw";

export async function resetDatabase(): Promise<void> {
  await env.DB.prepare("DROP TABLE IF EXISTS provider_attempts").run();
  await env.DB.prepare("DROP TABLE IF EXISTS send_requests").run();

  for (const statement of schema
    .split(";")
    .map((value) => value.trim())
    .filter(Boolean)) {
    await env.DB.prepare(statement).run();
  }
}
