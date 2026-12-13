-- Up Migration
ALTER TABLE employee_profiles
  ADD COLUMN bank_details_nonce BYTEA,
  ADD COLUMN bank_details_ciphertext BYTEA,
  ADD COLUMN bank_details_auth_tag BYTEA,
  ADD CONSTRAINT employee_profiles_bank_details_encryption_check
    CHECK (
      (bank_details_nonce IS NULL AND bank_details_ciphertext IS NULL AND bank_details_auth_tag IS NULL)
      OR
      (bank_details_nonce IS NOT NULL AND octet_length(bank_details_nonce) = 12
       AND bank_details_ciphertext IS NOT NULL
       AND bank_details_auth_tag IS NOT NULL AND octet_length(bank_details_auth_tag) = 16)
    );

CREATE TABLE hr_document_templates (
  type VARCHAR(10) PRIMARY KEY CHECK (type IN ('offer', 'joining')),
  file_name VARCHAR(255) NOT NULL,
  s3_key TEXT NOT NULL UNIQUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE employee_hr_documents (
  employee_id UUID NOT NULL REFERENCES employee_profiles(employee_id) ON DELETE CASCADE,
  type VARCHAR(10) NOT NULL CHECK (type IN ('offer', 'joining')),
  s3_key TEXT NOT NULL UNIQUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (employee_id, type)
);

-- Down Migration
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM employee_hr_documents) OR EXISTS (SELECT 1 FROM hr_document_templates) THEN
    RAISE EXCEPTION 'Cannot roll back HR document storage while documents or templates exist';
  END IF;
END;
$$;

DROP TABLE employee_hr_documents;
DROP TABLE hr_document_templates;
ALTER TABLE employee_profiles
  DROP CONSTRAINT employee_profiles_bank_details_encryption_check,
  DROP COLUMN bank_details_nonce,
  DROP COLUMN bank_details_ciphertext,
  DROP COLUMN bank_details_auth_tag;
