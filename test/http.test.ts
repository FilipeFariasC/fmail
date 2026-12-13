import { describe, expect, it } from "vitest";
import { HttpError } from "../src/domain/errors";
import { parseMultipartSend } from "../src/http/multipart";

function sendForm(): FormData {
  const form = new FormData();
  form.set("idempotencyKey", "idempotency-key-123456");
  form.set("from", "sender@example.com");
  form.set("to", "recipient@example.net");
  form.set("subject", "Hello");
  form.set("content", "Hello world");
  form.set("contentType", "text/plain");
  return form;
}

function templateForm(): FormData {
  const form = sendForm();
  form.delete("content");
  form.set("template", "Hello {{name}}");
  form.set("templateData", JSON.stringify({ name: "Ada" }));
  return form;
}

function storedTemplateForm(): FormData {
  const form = sendForm();
  form.delete("content");
  form.set("templateId", "welcome");
  form.set("templateData", JSON.stringify({ user: { name: "Ada" }, items: [1, 2] }));
  return form;
}

describe("parseMultipartSend", () => {
  it("maps multipart fields and an attachment", async () => {
    const form = sendForm();
    form.set(
      "attachment",
      new File([new Uint8Array([1, 2, 3])], "note.txt", { type: "text/plain" }),
    );
    const request = new Request("https://example.com/send", {
      method: "POST",
      body: form,
    });

    const parsed = await parseMultipartSend(request, 20_000_000);

    expect(parsed).toMatchObject({
      idempotencyKey: "idempotency-key-123456",
      from: "sender@example.com",
      to: "recipient@example.net",
      subject: "Hello",
      content: "Hello world",
      contentType: "text/plain",
    });
    expect(parsed.attachment).toMatchObject({
      filename: "note.txt",
      contentType: "text/plain",
    });
    expect((parsed.attachment as { content: Uint8Array }).content).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });

  it("rejects a missing required field", async () => {
    const form = sendForm();
    form.delete("subject");
    const request = new Request("https://example.com/send", {
      method: "POST",
      body: form,
    });

    await expect(parseMultipartSend(request, 20_000_000)).rejects.toBeInstanceOf(HttpError);
  });

  it("keeps an empty direct body a 400 error without a template", async () => {
    const form = sendForm();
    form.set("content", "");
    const request = new Request("https://example.com/send", {
      method: "POST",
      body: form,
    });

    await expect(parseMultipartSend(request, 20_000_000)).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });
  });

  it("leaves an empty content part to body-source validation when a template is present", async () => {
    const form = templateForm();
    form.set("content", "");
    const request = new Request("https://example.com/send", {
      method: "POST",
      body: form,
    });

    const parsed = await parseMultipartSend(request, 20_000_000);

    expect(parsed).toMatchObject({ content: "", template: "Hello {{name}}" });
  });

  it("maps template and template data without content", async () => {
    const request = new Request("https://example.com/send", {
      method: "POST",
      body: templateForm(),
    });

    const parsed = await parseMultipartSend(request, 20_000_000);

    expect(parsed).toMatchObject({
      template: "Hello {{name}}",
      templateData: { name: "Ada" },
      contentType: "text/plain",
    });
    expect(parsed).not.toHaveProperty("content");
  });

  it("maps stored template fields with nested data", async () => {
    const request = new Request("https://example.com/send", {
      method: "POST",
      body: storedTemplateForm(),
    });

    const parsed = await parseMultipartSend(request, 20_000_000);

    expect(parsed).toMatchObject({
      templateId: "welcome",
      templateData: { user: { name: "Ada" }, items: [1, 2] },
      contentType: "text/plain",
    });
    expect(parsed).not.toHaveProperty("content");
    expect(parsed).not.toHaveProperty("template");
  });

  it("rejects template data sent as a file part", async () => {
    const form = templateForm();
    form.delete("templateData");
    form.set("templateData", new File(["{}"], "template-data.json", { type: "application/json" }));
    const request = new Request("https://example.com/send", {
      method: "POST",
      body: form,
    });

    await expect(parseMultipartSend(request, 20_000_000)).rejects.toMatchObject({
      status: 400,
      code: "TEMPLATE_VALIDATION_ERROR",
    });
  });

  it.each([
    ["malformed JSON", "{not-json"],
    ["an array root", "[]"],
    ["a scalar root", '"value"'],
    ["a null root", "null"],
  ])("rejects template data with %s", async (_label, templateData) => {
    const form = templateForm();
    form.set("templateData", templateData);
    const request = new Request("https://example.com/send", {
      method: "POST",
      body: form,
    });

    await expect(parseMultipartSend(request, 20_000_000)).rejects.toMatchObject({
      status: 400,
      code: "TEMPLATE_VALIDATION_ERROR",
    });
  });

  it("rejects an oversized attachment", async () => {
    const form = sendForm();
    form.set(
      "attachment",
      new File([new Uint8Array([1, 2, 3])], "note.txt", { type: "text/plain" }),
    );
    const request = new Request("https://example.com/send", {
      method: "POST",
      body: form,
    });

    await expect(parseMultipartSend(request, 2)).rejects.toMatchObject({ status: 413 });
  });

  it("rejects an oversized body without relying on content-length", async () => {
    const boundary = "----fmail-test";
    const body = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="content"',
      "",
      "x".repeat(1_048_600),
      `--${boundary}--`,
      "",
    ].join("\r\n");
    const request = new Request("https://example.com/send", {
      method: "POST",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      body,
    });
    expect(request.headers.get("content-length")).toBeNull();

    await expect(parseMultipartSend(request, 1)).rejects.toMatchObject({ status: 413 });
  });
});
