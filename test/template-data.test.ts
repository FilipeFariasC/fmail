import { describe, expect, it } from "vitest";
import { parseStoredTemplateData } from "../src/domain/template-data";

function expectInvalid(value: unknown): void {
  expect(() => parseStoredTemplateData(value)).toThrowError(
    expect.objectContaining({ code: "TEMPLATE_VALIDATION_ERROR" }),
  );
}

describe("parseStoredTemplateData", () => {
  it("accepts nested JSON-compatible data", () => {
    const data = {
      name: "Ada",
      active: true,
      count: 3,
      missing: null,
      items: [{ name: "One" }, { name: "Two" }],
      meta: { nested: { value: "ok" } },
    };

    expect(parseStoredTemplateData(data)).toBe(data);
  });

  it.each([
    ["null root", null],
    ["array root", []],
    ["string root", "value"],
    ["number root", 1],
    ["undefined root", undefined],
    ["Date value", { value: new Date() }],
    ["Map value", { value: new Map() }],
    ["function value", { value: () => undefined }],
    ["bigint value", { value: 1n }],
    ["NaN value", { value: Number.NaN }],
    ["Infinity value", { value: Number.POSITIVE_INFINITY }],
  ])("rejects %s", (_label, value) => {
    expectInvalid(value);
  });

  it.each(["__proto__", "prototype", "constructor"])("rejects the %s key at any depth", (key) => {
    expectInvalid({ [key]: "value" });
    expectInvalid({ nested: { [key]: "value" } });
  });

  it("rejects circular references", () => {
    const value: Record<string, unknown> = {};
    value.self = value;

    expectInvalid(value);
  });

  it("rejects data deeper than the depth limit", () => {
    const root: Record<string, unknown> = {};
    let cursor = root;
    for (let depth = 0; depth < 18; depth += 1) {
      const next: Record<string, unknown> = {};
      cursor.next = next;
      cursor = next;
    }

    expectInvalid(root);
  });
});
