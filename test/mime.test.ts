import { describe, expect, it } from "vitest";
import { buildRawMime } from "../src/providers/aws-ses/mime";
import { normalizedInput } from "./helpers";

describe("buildRawMime", () => {
  it("builds an HTML message with a base64 attachment", () => {
    const raw = buildRawMime(
      normalizedInput({
        subject: "Invoice",
        contentType: "text/html",
        content: "<h1>Hello</h1>",
        attachment: {
          filename: "note.txt",
          contentType: "text/plain",
          content: new Uint8Array([104, 101, 108, 108, 111]),
        },
      }),
    );

    const text = new TextDecoder().decode(raw);
    expect(text).toContain("Content-Type: text/html; charset=UTF-8");
    expect(text).toContain('filename="note.txt"');
    expect(text).toContain("Content-Disposition: attachment");
    expect(text).toContain("Content-Transfer-Encoding: base64");
  });
});
