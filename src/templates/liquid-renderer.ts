import { Liquid, TagToken, type LiquidOptions, type Template } from "liquidjs";
import { textByteLength } from "../domain/encoding";
import { FmailValidationError } from "../domain/errors";
import { templateValidationError } from "../domain/template-errors";
import type { TemplateRenderer } from "../domain/template-renderer";
import type { ContentType, TemplateData } from "../domain/types";

// Tags that could escape the sandbox or read files. Stored templates are
// curated, but rejecting them here keeps the capability surface explicit.
const deniedTags = new Set(["raw", "include", "render", "layout", "liquid"]);

// `raw` bypasses HTML escaping. Date filters can read the current clock, which
// would make rendering non-deterministic; `sample` is random. None are needed
// for transactional templates.
const deniedFilters = new Set([
  "raw",
  "date",
  "date_to_long_string",
  "date_to_rfc822",
  "date_to_string",
  "date_to_xmlschema",
  "sample",
]);

const sharedOptions: LiquidOptions = {
  cache: false,
  ownPropertyOnly: true,
  strictFilters: true,
  strictVariables: true,
  dynamicPartials: false,
  relativeReference: false,
  // Cooperative LiquidJS safeguards; the Worker's CPU/memory limits remain the
  // hard backstop. The output byte limit is enforced after rendering.
  parseLimit: 20_000_000,
  renderLimit: 100,
  memoryLimit: 10_000_000,
};

const htmlEngine = new Liquid({ ...sharedOptions, outputEscape: "escape" });
const textEngine = new Liquid(sharedOptions);

for (const engine of [htmlEngine, textEngine]) {
  for (const filter of deniedFilters) {
    engine.registerFilter(filter, () => {
      throw new Error("Template filter is not allowed.");
    });
  }
}

export class LiquidTemplateRenderer implements TemplateRenderer {
  async render(
    content: string,
    contentType: ContentType,
    data: TemplateData,
    maxOutputBytes: number,
  ): Promise<string> {
    try {
      const engine = contentType === "text/html" ? htmlEngine : textEngine;
      const templates = engine.parse(content);
      assertAllowedTags(templates);

      const rendered: unknown = await engine.render(templates, data);
      if (typeof rendered !== "string") {
        throw templateValidationError();
      }
      if (textByteLength(rendered) === 0) {
        throw templateValidationError();
      }
      if (textByteLength(rendered) > maxOutputBytes) {
        throw new FmailValidationError(
          "PAYLOAD_TOO_LARGE",
          "The rendered message exceeds the size limit.",
        );
      }
      return rendered;
    } catch (error) {
      if (error instanceof FmailValidationError) {
        throw error;
      }
      // Never surface engine errors: they can include template source or data.
      throw templateValidationError();
    }
  }
}

function assertAllowedTags(templates: Template[]): void {
  for (const template of templates) {
    const token = template.token;
    if (token instanceof TagToken && deniedTags.has(token.name)) {
      throw templateValidationError();
    }

    if (!template.children) {
      continue;
    }

    const iterator = template.children(false, true);
    for (;;) {
      const next = iterator.next();
      if (Array.isArray(next.value)) {
        assertAllowedTags(next.value as Template[]);
      }
      if (next.done) {
        break;
      }
    }
  }
}
