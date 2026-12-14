-- Up Migration
CREATE TABLE personal_loan_disbursement_proofs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id UUID NOT NULL
    REFERENCES personal_loan_applications(id) ON DELETE RESTRICT,
  uploaded_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  uploaded_by_name VARCHAR(200) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  s3_key VARCHAR(1024) NOT NULL UNIQUE,
  content_type VARCHAR(32) NOT NULL
    CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  file_size INTEGER NOT NULL CHECK (file_size > 0 AND file_size <= 10485760),
  status VARCHAR(16) NOT NULL DEFAULT 'Pending Upload'
    CHECK (status IN ('Pending Upload', 'Uploaded')),
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  uploaded_at TIMESTAMPTZ,
  CHECK (
    (status = 'Uploaded' AND uploaded_at IS NOT NULL) OR
    (status = 'Pending Upload' AND uploaded_at IS NULL)
  )
);

CREATE UNIQUE INDEX idx_personal_loan_disbursement_proofs_current
  ON personal_loan_disbursement_proofs (application_id)
  WHERE is_current;

CREATE INDEX idx_personal_loan_disbursement_proofs_uploaded
  ON personal_loan_disbursement_proofs (application_id, status)
  WHERE is_current;

-- Down Migration
DROP TABLE personal_loan_disbursement_proofs;
