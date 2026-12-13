import type { StoredTemplate } from "./types";

// Inner-layer contract: the application only needs to resolve admin-managed
// templates by ID. The D1 adapter implements this at the storage boundary.
export interface TemplateRepository {
  findById(templateId: string): Promise<StoredTemplate | null>;
}
