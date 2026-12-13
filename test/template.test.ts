import { describe, expect, it } from "vitest";
import exampleTemplate from "../templates/template.html.example?raw";
import { renderTemplate } from "../src/domain/template";

const maxBytes = 20_000_000;

function render(
  template: string,
  data: Readonly<Record<string, string>>,
  contentType: "text/plain" | "text/html" = "text/plain",
): string {
  return renderTemplate(template, data, contentType, maxBytes);
}

function expectTemplateError(renderOutput: () => string): void {
  expect(renderOutput).toThrowError(expect.objectContaining({ code: "TEMPLATE_VALIDATION_ERROR" }));
}

describe("renderTemplate", () => {
  it("replaces every placeholder occurrence in plain text", () => {
    const rendered = render("Olá, {{nome}} / {{nome}}!", { nome: "Ada & <Bob>" });

    expect(rendered).toBe("Olá, Ada & <Bob> / Ada & <Bob>!");
  });

  it("inserts dollar replacement sequences literally", () => {
    const value = "$& $` $' $$";

    expect(render("{{value}}", { value })).toBe(value);
  });

  it("escapes only interpolated values in HTML", () => {
    const rendered = render("<p>{{value}}</p>", { value: `<&>"'` }, "text/html");

    expect(rendered).toBe("<p>&lt;&amp;&gt;&quot;&#39;</p>");
  });

  it("does not escape template markup in HTML", () => {
    const rendered = render('<p class="greeting">{{name}}</p>', { name: "Ada" }, "text/html");

    expect(rendered).toBe('<p class="greeting">Ada</p>');
  });

  it("allows context properties the template does not reference", () => {
    const rendered = render("Hello {{name}}", {
      name: "Ada",
      unused: "not rendered",
    });

    expect(rendered).toBe("Hello Ada");
  });

  it("keeps single braces and ordinary text literal", () => {
    expect(render("a {name} b }} c", {})).toBe("a {name} b }} c");
  });

  it.each([
    ["missing key", "Hello {{missing}}", { name: "Ada" }],
    ["unclosed placeholder", "Hello {{name", { name: "Ada" }],
    ["nested path", "Hello {{user.name}}", { name: "Ada" }],
    ["directive", "{{#if ok}}yes{{/if}}", { ok: "true" }],
    ["empty expression", "Hello {{}}", { name: "Ada" }],
    ["padding", "Hello {{ name }}", { name: "Ada" }],
  ])("rejects a %s", (_label, template, data) => {
    expectTemplateError(() => render(template, data));
  });

  it("rejects an empty rendered body", () => {
    expectTemplateError(() => render("{{value}}", { value: "" }));
    expectTemplateError(() => render("", {}));
  });

  it("does not resolve inherited properties", () => {
    const data = Object.create({ name: "inherited" }) as Record<string, string>;

    expectTemplateError(() => render("Hello {{name}}", data));
  });

  it("does not evaluate prototype-shaped names as object paths", () => {
    expectTemplateError(() => render("{{__proto__}}", {}));
    expectTemplateError(() => render("{{constructor}}", {}));
  });

  it("stops when repeated placeholders exceed the output limit", () => {
    expect(() =>
      renderTemplate("{{value}}", { value: "0123456789" }, "text/plain", 9),
    ).toThrowError(expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }));
    expect(() =>
      renderTemplate("{{value}}{{value}}", { value: "0123456789" }, "text/plain", 10),
    ).toThrowError(expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }));
  });

  it("accepts an output exactly at the limit", () => {
    expect(renderTemplate("{{value}}", { value: "0123456789" }, "text/plain", 10)).toBe(
      "0123456789",
    );
  });

  it("rejects a template with too many placeholders", () => {
    expect(() => render("{{value}}".repeat(10_001), { value: "x" })).toThrowError(
      expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }),
    );
  });

  it("renders the shipped HTML example with its documented variables", () => {
    const rendered = render(
      exampleTemplate,
      {
        titulo: "Título & <teste>",
        nome: "Ada",
        mensagem: "Olá",
        link: "https://example.com/path?a=1&b=2",
        texto_link: "Abrir",
        rodape: "Rodapé",
      },
      "text/html",
    );

    expect(rendered).not.toContain("{{");
    expect(rendered).toContain("Título &amp; &lt;teste&gt;");
    expect(rendered).toContain('href="https://example.com/path?a=1&amp;b=2"');
  });
});
