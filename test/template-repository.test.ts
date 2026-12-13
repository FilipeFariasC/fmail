import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { D1TemplateRepository } from "../src/storage/d1-template-repository";
import { resetDatabase } from "./database";

describe("D1TemplateRepository", () => {
  const repository = new D1TemplateRepository(env.DB);

  beforeEach(async () => {
    await resetDatabase();
  });

  it("finds a stored template by ID", async () => {
    await env.DB.prepare(
      `INSERT INTO stored_templates
        (template_id, content, content_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(
        "welcome",
        "<p>Hello {{ name }}</p>",
        "text/html",
        "2026-12-13T00:00:00.000Z",
        "2026-12-13T00:00:00.000Z",
      )
      .run();

    await expect(repository.findById("welcome")).resolves.toEqual({
      templateId: "welcome",
      content: "<p>Hello {{ name }}</p>",
      contentType: "text/html",
      createdAt: "2026-12-13T00:00:00.000Z",
      updatedAt: "2026-12-13T00:00:00.000Z",
    });
  });

  it("returns null for an unknown ID", async () => {
    await expect(repository.findById("missing")).resolves.toBeNull();
  });
});
