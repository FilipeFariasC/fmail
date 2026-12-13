import { describe, expect, it } from "vitest";
import type { TemplateData } from "../src/domain/types";
import { LiquidTemplateRenderer } from "../src/templates/liquid-renderer";

const renderer = new LiquidTemplateRenderer();
const maxBytes = 20_000_000;

function render(
  content: string,
  data: TemplateData,
  contentType: "text/plain" | "text/html" = "text/html",
): Promise<string> {
  return renderer.render(content, contentType, data, maxBytes);
}

describe("LiquidTemplateRenderer", () => {
  it("renders conditionals and loops with nested data", async () => {
    const rendered = await render(
      "{% if premium %}Premium{% else %}Free{% endif %}: " +
        "{% for item in items %}{{ item.name }};{% endfor %}",
      { premium: true, items: [{ name: "Ada" }, { name: "Bob" }] },
    );

    expect(rendered).toBe("Premium: Ada;Bob;");
  });

  it("renders assign, capture, and case statements", async () => {
    const rendered = await render(
      "{% assign total = 2 | plus: 3 %}{% capture label %}{{ total }}{% endcapture %}" +
        "{% case total %}{% when 5 %}{{ label }}{% else %}other{% endcase %}",
      {},
      "text/plain",
    );

    expect(rendered).toBe("5");
  });

  it("escapes HTML output only in HTML templates", async () => {
    expect(await render("<p>{{ value }}</p>", { value: `<&>"'` })).toBe(
      "<p>&lt;&amp;&gt;&#34;&#39;</p>",
    );
    expect(await render("{{ value }}", { value: `<&>"'` }, "text/plain")).toBe(`<&>"'`);
  });

  it("rejects the raw tag, including inside blocks", async () => {
    await expect(render("{% raw %}{{ value }}{% endraw %}", { value: "x" })).rejects.toMatchObject({
      code: "TEMPLATE_VALIDATION_ERROR",
    });
    await expect(
      render("{% if ok %}{% raw %}{{ value }}{% endraw %}{% endif %}", { ok: true, value: "x" }),
    ).rejects.toMatchObject({ code: "TEMPLATE_VALIDATION_ERROR" });
  });

  it.each([
    ["raw filter", "{{ value | raw }}"],
    ["date filter", "{{ value | date: '%Y' }}"],
    ["include tag", "{% include 'partial' %}"],
    ["render tag", "{% render 'partial' %}"],
    ["layout tag", "{% layout 'base' %}"],
    ["liquid tag", "{% liquid assign x = 1 %}"],
  ])("rejects the %s", async (_label, template) => {
    await expect(render(template, { value: "2026-01-01" })).rejects.toMatchObject({
      code: "TEMPLATE_VALIDATION_ERROR",
    });
  });

  it("rejects missing variables and unknown filters", async () => {
    await expect(render("{{ missing }}", {})).rejects.toMatchObject({
      code: "TEMPLATE_VALIDATION_ERROR",
    });
    await expect(render("{{ value | unknown_filter }}", { value: "x" })).rejects.toMatchObject({
      code: "TEMPLATE_VALIDATION_ERROR",
    });
  });

  it("rejects empty rendered output", async () => {
    await expect(render("{% if ok %}{{ value }}{% endif %}", { ok: false })).rejects.toMatchObject({
      code: "TEMPLATE_VALIDATION_ERROR",
    });
  });

  it("rejects output over the size limit", async () => {
    await expect(
      renderer.render("{{ value }}", "text/plain", { value: "0123456789" }, 9),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("does not expose inherited properties", async () => {
    const data = Object.create({ inherited: "secret" }) as TemplateData;

    await expect(render("{{ inherited }}", data)).rejects.toMatchObject({
      code: "TEMPLATE_VALIDATION_ERROR",
    });
  });
});
