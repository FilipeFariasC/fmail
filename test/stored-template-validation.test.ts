import { describe, expect, it } from "vitest";
import type { TemplateData } from "../src/domain/types";
import {
  parseSendEmailRequest,
  parseSendEmailRequestWithTemplates,
} from "../src/domain/validation";
import { LiquidTemplateRenderer } from "../src/templates/liquid-renderer";
import { FakeTemplateRepository, validStoredTemplateInput } from "./helpers";

const maxBytes = 20_000_000;
const renderer = new LiquidTemplateRenderer();

function buildRepository(content = "<p>Hello {{ name }}</p>", contentType = "text/html") {
  const templates = new FakeTemplateRepository();
  templates.add({
    templateId: "welcome",
    content,
    contentType: contentType as "text/html" | "text/plain",
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
  });
  return templates;
}

function parse(input: unknown, templates = buildRepository()) {
  return parseSendEmailRequestWithTemplates(input, maxBytes, templates, renderer);
}

function expectTemplateError(parseCall: () => Promise<unknown>): Promise<void> {
  return expect(parseCall()).rejects.toMatchObject({ code: "TEMPLATE_VALIDATION_ERROR" });
}

describe("stored template validation", () => {
  it("renders a stored template with nested data", async () => {
    const templates = buildRepository(
      "{% if active %}{% for item in items %}{{ item.name }};{% endfor %}{% endif %}",
      "text/plain",
    );
    const result = await parse(
      validStoredTemplateInput({
        contentType: "text/plain",
        templateData: { active: true, items: [{ name: "Ada" }, { name: "Bob" }] },
      }),
      templates,
    );

    expect(result.content).toBe("Ada;Bob;");
    expect(result.contentType).toBe("text/plain");
  });

  it("rejects an unknown template ID", async () => {
    await expect(parse(validStoredTemplateInput({ templateId: "missing" }))).rejects.toMatchObject({
      code: "TEMPLATE_NOT_FOUND",
    });
  });

  it("rejects a content-type mismatch", async () => {
    await expectTemplateError(() => parse(validStoredTemplateInput({ contentType: "text/plain" })));
  });

  it("rejects a raw tag before rendering", async () => {
    await expectTemplateError(() =>
      parse(validStoredTemplateInput(), buildRepository("{% raw %}{{ name }}{% endraw %}")),
    );
  });

  it("rejects an invalid template ID shape", async () => {
    await expectTemplateError(() => parse(validStoredTemplateInput({ templateId: "bad id" })));
  });

  it("requires template data", async () => {
    const input: Record<string, unknown> = { ...validStoredTemplateInput() };
    delete input.templateData;

    await expectTemplateError(() => parse(input));
  });

  it("rejects mixing a stored template with direct content", async () => {
    await expectTemplateError(() => parse({ ...validStoredTemplateInput(), content: "Hello" }));
  });

  it("rejects mixing a stored template with a literal template", async () => {
    await expectTemplateError(() =>
      parse({ ...validStoredTemplateInput(), template: "Hello {{ name }}" }),
    );
  });

  it("rejects a non-object data root", async () => {
    await expectTemplateError(() =>
      parse(
        validStoredTemplateInput({
          templateData: ["Ada"] as unknown as TemplateData,
        }),
      ),
    );
  });

  it("enforces the raw template input size limit", async () => {
    await expect(
      parseSendEmailRequestWithTemplates(
        validStoredTemplateInput({ templateData: { value: "x".repeat(100) } }),
        100,
        buildRepository("x".repeat(100)),
        renderer,
      ),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("enforces the rendered output size limit", async () => {
    await expect(
      parseSendEmailRequestWithTemplates(
        validStoredTemplateInput({
          templateData: { value: "0123456789" },
          contentType: "text/plain",
        }),
        90,
        buildRepository("{% for i in (1..10) %}{{ value }}{% endfor %}", "text/plain"),
        renderer,
      ),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("keeps the synchronous parser for non-stored sources", () => {
    expect(() => parseSendEmailRequest(validStoredTemplateInput(), maxBytes)).toThrowError(
      expect.objectContaining({ code: "TEMPLATE_VALIDATION_ERROR" }),
    );
  });
});
