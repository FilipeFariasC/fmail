CREATE TABLE stored_templates (
  template_id TEXT PRIMARY KEY,
  content TEXT NOT NULL CHECK (length(content) > 0),
  content_type TEXT NOT NULL CHECK (content_type IN ('text/plain', 'text/html')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
