import type { ContentType, TemplateData } from "./types";

// Inner-layer contract for stored-template rendering. The LiquidJS adapter
// lives outside the domain so the rendering engine remains replaceable.
export interface TemplateRenderer {
  render(
    content: string,
    contentType: ContentType,
    data: TemplateData,
    maxOutputBytes: number,
  ): Promise<string>;
}
