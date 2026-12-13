import { env } from "cloudflare:workers";
import initialSchema from "../migrations/0001_initial.sql?raw";
import storedTemplatesSchema from "../migrations/0002_stored_templates.sql?raw";

const schemas = [initialSchema, storedTemplatesSchema];

export async function resetDatabase(): Promise<void> {
  await env.DB.prepare("DROP TABLE IF EXISTS provider_attempts").run();
  await env.DB.prepare("DROP TABLE IF EXISTS send_requests").run();
  await env.DB.prepare("DROP TABLE IF EXISTS stored_templates").run();

  for (const schema of schemas) {
    for (const statement of schema
      .split(";")
      .map((value) => value.trim())
      .filter(Boolean)) {
      await env.DB.prepare(statement).run();
    }
  }
}
