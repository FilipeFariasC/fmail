import { describe, expect, it } from "vitest";
import { FmailValidationError } from "../src/domain/errors";
import { parseSendEmailRequest } from "../src/domain/validation";
import { validInput, validTemplateInput } from "./helpers";

describe("parseSendEmailRequest", () => {
  it("normalizes a valid HTML request", () => {
    const result = parseSendEmailRequest(
      validInput({
        from: " Sender@Example.COM ",
        to: "Recipient@Example.NET",
      }),
      20_000_000,
    );

    expect(result.from).toBe("sender@example.com");
    expect(result.to).toBe("recipient@example.net");
    expect(result.fromDomain).toBe("example.com");
    expect(result.toDomain).toBe("example.net");
    expect(result.contentType).toBe("text/html");
  });

  it("rejects an invalid recipient with the recipient code", () => {
    expect(() =>
      parseSendEmailRequest(validInput({ to: "not-an-email" }), 20_000_000),
    ).toThrowError(expect.objectContaining({ code: "RECIPIENT_SYNTAX" }));
  });

  it("rejects CR/LF in the subject", () => {
    expect(() =>
      parseSendEmailRequest(
        validInput({ subject: "Hello\r\nBcc: attacker@example.net" }),
        20_000_000,
      ),
    ).toThrowError(FmailValidationError);
  });

  it("rejects executable attachments", () => {
    expect(() =>
      parseSendEmailRequest(
        validInput({
          attachment: {
            filename: "payload.exe",
            contentType: "application/octet-stream",
            content: new Uint8Array([1, 2, 3]),
          },
        }),
        20_000_000,
      ),
    ).toThrowError(expect.objectContaining({ code: "UNSUPPORTED_MEDIA_TYPE" }));
  });

  it("rejects unsafe attachment filenames", () => {
    expect(() =>
      parseSendEmailRequest(
        validInput({
          attachment: {
            filename: 'note".txt',
            contentType: "text/plain",
            content: new Uint8Array([1, 2, 3]),
          },
        }),
        20_000_000,
      ),
    ).toThrowError(FmailValidationError);
  });

  it("enforces the total message size", () => {
    expect(() => parseSendEmailRequest(validInput({ content: "12345678901" }), 10)).toThrowError(
      expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }),
    );
  });

  it("accepts ArrayBuffer attachment content", () => {
    const result = parseSendEmailRequest(
      {
        ...validInput(),
        attachment: {
          filename: "note.txt",
          contentType: "text/plain",
          content: new Uint8Array([1, 2, 3]).buffer,
        },
      },
      20_000_000,
    );

    expect(result.attachment?.content).toEqual(new Uint8Array([1, 2, 3]));
  });

  describe("template requests", () => {
    it("renders a plain-text template with flat string data", () => {
      const result = parseSendEmailRequest(
        validTemplateInput({
          template: "Olá, {{nome}} / {{nome}}",
          templateData: { nome: "Ada & <Bob>" },
          contentType: "text/plain",
        }),
        20_000_000,
      );

      expect(result.content).toBe("Olá, Ada & <Bob> / Ada & <Bob>");
      expect(result.contentType).toBe("text/plain");
    });

    it("escapes only values in an HTML template", () => {
      const result = parseSendEmailRequest(
        validTemplateInput({
          template: "<p>{{value}}</p>",
          templateData: { value: "<&>\"'" },
        }),
        20_000_000,
      );

      expect(result.content).toBe("<p>&lt;&amp;&gt;&quot;&#39;</p>");
    });

    it("renders a template without placeholders when data is an empty object", () => {
      const result = parseSendEmailRequest(
        validTemplateInput({
          template: "Hello",
          templateData: {},
          contentType: "text/plain",
        }),
        20_000_000,
      );

      expect(result.content).toBe("Hello");
    });

    it("keeps a valid attachment with a template body", () => {
      const result = parseSendEmailRequest(
        validTemplateInput({
          template: "Hello {{name}}",
          templateData: { name: "Ada" },
          contentType: "text/plain",
          attachment: {
            filename: "note.txt",
            contentType: "text/plain",
            content: new Uint8Array([1, 2, 3]),
          },
        }),
        20_000_000,
      );

      expect(result.content).toBe("Hello Ada");
      expect(result.attachment?.filename).toBe("note.txt");
      expect(result.attachment?.content).toEqual(new Uint8Array([1, 2, 3]));
    });

    it("requires template data even when the template has no placeholders", () => {
      const input: Record<string, unknown> = { ...validTemplateInput({ template: "Hello" }) };
      delete input.templateData;

      expect(() => parseSendEmailRequest(input, 20_000_000)).toThrowError(
        expect.objectContaining({ code: "TEMPLATE_VALIDATION_ERROR" }),
      );
    });

    it.each([
      ["neither body source", withoutContent()],
      ["content and template", { ...validInput(), template: "Hello", templateData: {} }],
      ["content and template data", { ...validInput(), templateData: {} }],
      ["template data without template", { ...withoutContent(), templateData: {} }],
      [
        "empty content and a template",
        { ...validInput(), content: "", template: "Hello", templateData: {} },
      ],
    ])("rejects %s", (_label, input) => {
      expect(() => parseSendEmailRequest(input, 20_000_000)).toThrowError(
        expect.objectContaining({ code: "TEMPLATE_VALIDATION_ERROR" }),
      );
    });

    it.each([
      ["a missing variable", validTemplateInput({ template: "Hi {{missing}}" })],
      [
        "a nested value",
        validTemplateInput({
          templateData: { name: { first: "Ada" } } as unknown as Record<string, string>,
        }),
      ],
      [
        "a numeric value",
        validTemplateInput({
          templateData: { name: 1 } as unknown as Record<string, string>,
        }),
      ],
      [
        "an array value",
        validTemplateInput({
          templateData: { name: ["Ada"] } as unknown as Record<string, string>,
        }),
      ],
      [
        "a non-object root",
        validTemplateInput({
          templateData: ["Ada"] as unknown as Record<string, string>,
        }),
      ],
      [
        "an empty rendered body",
        validTemplateInput({ template: "{{name}}", templateData: { name: "" } }),
      ],
    ])("rejects %s", (_label, input) => {
      expect(() => parseSendEmailRequest(input, 20_000_000)).toThrowError(
        expect.objectContaining({ code: "TEMPLATE_VALIDATION_ERROR" }),
      );
    });

    it("enforces the size limit on raw template input", () => {
      expect(() =>
        parseSendEmailRequest(
          validTemplateInput({ template: "x".repeat(101), templateData: {} }),
          100,
        ),
      ).toThrowError(expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }));
    });

    it("enforces the size limit on the rendered output", () => {
      expect(() =>
        parseSendEmailRequest(
          validTemplateInput({
            template: "{{v}}".repeat(11),
            templateData: { v: "0123456789" },
            contentType: "text/plain",
          }),
          100,
        ),
      ).toThrowError(expect.objectContaining({ code: "PAYLOAD_TOO_LARGE" }));
    });
  });
});

function withoutContent(): Record<string, unknown> {
  const input: Record<string, unknown> = { ...validInput() };
  delete input.content;
  return input;
}
