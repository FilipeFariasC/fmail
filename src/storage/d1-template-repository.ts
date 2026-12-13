import type { TemplateRepository } from "../domain/template-repository";
import type { ContentType, StoredTemplate } from "../domain/types";

interface StoredTemplateRow {
  template_id: string;
  content: string;
  content_type: ContentType;
  created_at: string;
  updated_at: string;
}

export class D1TemplateRepository implements TemplateRepository {
  constructor(private readonly db: D1Database) {}

  async findById(templateId: string): Promise<StoredTemplate | null> {
    const row = await this.db
      .prepare(
        `SELECT template_id, content, content_type, created_at, updated_at
         FROM stored_templates
         WHERE template_id = ?`,
      )
      .bind(templateId)
      .first<StoredTemplateRow>();

    if (!row) {
      return null;
    }

    return {
      templateId: row.template_id,
      content: row.content,
      contentType: row.content_type,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
