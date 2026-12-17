-- Up Migration
ALTER TABLE employee_permissions
  DROP CONSTRAINT employee_permissions_permission_check;

ALTER TABLE employee_permissions
  ADD CONSTRAINT employee_permissions_permission_check
    CHECK (permission IN (
      'members.read',
      'members.create',
      'members.update',
      'members.deactivate',
      'member_files.upload',
      'member_files.download',
      'member_assessment.credit_check',
      'personal_loans.read',
      'personal_loans.create',
      'personal_loans.update',
      'personal_loans.verify',
      'personal_loans.approve'
    ));

CREATE SEQUENCE personal_loan_application_number_seq;

CREATE TABLE personal_loan_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_number VARCHAR(32) NOT NULL UNIQUE DEFAULT (
    'PL-' || TO_CHAR(CURRENT_DATE, 'YYYY') || '-' ||
    LPAD(NEXTVAL('personal_loan_application_number_seq')::TEXT, 6, '0')
  ),
  member_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  member_number VARCHAR(50) NOT NULL,
  status VARCHAR(32) NOT NULL
    CHECK (status IN (
      'Draft',
      'Pending Verification',
      'Pending Approval',
      'Approved',
      'Rejected',
      'Returned for Correction'
    )),
  applicant_name VARCHAR(200) NOT NULL,
  mobile_number VARCHAR(30) NOT NULL,
  branch_name VARCHAR(200) NOT NULL,
  requested_amount NUMERIC(14, 2) NOT NULL CHECK (requested_amount >= 1000),
  application_date DATE NOT NULL,
  assigned_employee VARCHAR(200) NOT NULL DEFAULT 'Unassigned',
  application_data_nonce BYTEA NOT NULL,
  application_data_ciphertext BYTEA NOT NULL,
  application_data_auth_tag BYTEA NOT NULL,
  activity JSONB NOT NULL DEFAULT '[]'::jsonb,
  internal_notes JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ
);

CREATE INDEX idx_personal_loan_applications_status_created
  ON personal_loan_applications (status, created_at DESC);
CREATE INDEX idx_personal_loan_applications_member
  ON personal_loan_applications (member_id, created_at DESC);

-- Down Migration
DROP TABLE personal_loan_applications;
DROP SEQUENCE personal_loan_application_number_seq;

DELETE FROM employee_permissions
WHERE permission LIKE 'personal_loans.%';

ALTER TABLE employee_permissions
  DROP CONSTRAINT employee_permissions_permission_check;

ALTER TABLE employee_permissions
  ADD CONSTRAINT employee_permissions_permission_check
    CHECK (permission IN (
      'members.read',
      'members.create',
      'members.update',
      'members.deactivate',
      'member_files.upload',
      'member_files.download'
    ));
