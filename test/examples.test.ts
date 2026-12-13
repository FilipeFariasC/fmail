import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { EmailService } from "../src/app/email-service";
import { Hasher } from "../src/domain/hash";
import type { TemplateData } from "../src/domain/types";
import { D1SendRepository } from "../src/storage/d1-repository";
import { D1TemplateRepository } from "../src/storage/d1-template-repository";
import { LiquidTemplateRenderer } from "../src/templates/liquid-renderer";
import templateSql from "../examples/stored-templates/order-confirmation.sql?raw";
import templateDataJson from "../examples/stored-templates/order-confirmation.data.json?raw";
import { resetDatabase } from "./database";
import {
  FakeMxResolver,
  FakeProvider,
  FixedClock,
  SequentialIds,
  serviceConfig,
  validStoredTemplateInput,
} from "./helpers";

const hashKey = "test-address-hash-key-change-me-123456";
const templateData = JSON.parse(templateDataJson) as TemplateData;

function buildService() {
  const aws = new FakeProvider("aws-ses", { kind: "accepted", messageId: "aws-message" });
  const cloudflare = new FakeProvider("cloudflare-email", {
    kind: "accepted",
    messageId: "cloudflare-message",
  });
  const service = new EmailService({
    config: serviceConfig(),
    repository: new D1SendRepository(env.DB),
    templates: new D1TemplateRepository(env.DB),
    templateRenderer: new LiquidTemplateRenderer(),
    providers: [aws, cloudflare],
    hasher: new Hasher(hashKey),
    mxResolver: new FakeMxResolver(true),
    clock: new FixedClock(new Date("2026-12-06T12:00:00.000Z")),
    ids: new SequentialIds(),
  });
  return { service, aws };
}

function send(data: TemplateData) {
  const { service, aws } = buildService();
  return {
    aws,
    result: service.send(
      validStoredTemplateInput({
        templateId: "order-confirmation",
        templateData: data,
        contentType: "text/html",
      }),
      { kind: "internal", identityHmac: null },
    ),
  };
}

describe("order-confirmation example", () => {
  beforeEach(async () => {
    await resetDatabase();
    await env.DB.prepare(templateSql.trim().replace(/;$/, "")).run();
  });

  it("renders conditionals, loops, and nested objects to the provider", async () => {
    const { aws, result } = send(templateData);

    expect((await result).status).toBe("SENT");
    const content = aws.sentEmails[0]?.content ?? "";
    expect(content).toContain("<h1>Thanks Ada, order ORD-10421 is shipped</h1>");
    expect(content).toContain("Your tier is gold.");
    expect(content).toContain("Your order has left our warehouse.");
    expect(content).toContain("<td>T-shirt Size: M</td>");
    expect(content).toContain("<td>Mug (gift)</td>");
    expect(content).toContain("Discount WELCOME10: -4.5");
    expect(content).toContain("Total: 43.8 USD");
    expect(content).toContain('<a href="https://tracking.example.com/ORD-10421">');
    expect(content).toContain("Leave at the door,</li><li>Ring twice");
    expect(content).not.toContain("{{");
    expect(content).not.toContain("{%");
  });

  it("takes the alternate branches for optional values", async () => {
    const { aws, result } = send({
      ...templateData,
      customer: { firstName: "Ada", vip: false, loyaltyTier: null },
      discount: null,
      notes: [],
      giftMessage: null,
    });

    expect((await result).status).toBe("SENT");
    const content = aws.sentEmails[0]?.content ?? "";
    expect(content).not.toContain("Welcome back");
    expect(content).not.toContain("Discount");
    expect(content).toContain("<li>None</li>");
    expect(content).toContain("Total: 48.3 USD");
    expect(content).not.toContain("<blockquote>");
  });

  it("fails closed when a referenced key is missing", async () => {
    const withoutDiscount = { ...templateData };
    delete withoutDiscount.discount;
    const { aws, result } = send(withoutDiscount);

    const outcome = await result;
    expect(outcome.status).toBe("ERROR");
    expect(outcome.errorCode).toBe("TEMPLATE_VALIDATION_ERROR");
    expect(aws.sendCount).toBe(0);
  });

  it("escapes interpolated values in HTML output", async () => {
    const { aws, result } = send({
      ...templateData,
      customer: { firstName: "<script>alert(1)</script>", vip: false, loyaltyTier: null },
    });

    expect((await result).status).toBe("SENT");
    const content = aws.sentEmails[0]?.content ?? "";
    expect(content).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(content).not.toContain("<script>");
  });
});
