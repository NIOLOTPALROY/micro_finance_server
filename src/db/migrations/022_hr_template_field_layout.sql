-- Up Migration
ALTER TABLE hr_document_templates
  ADD COLUMN field_layout JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Down Migration
ALTER TABLE hr_document_templates
  DROP COLUMN field_layout;
