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
});
