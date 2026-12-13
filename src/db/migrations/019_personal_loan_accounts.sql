-- Up Migration
ALTER TABLE personal_loan_applications
  DROP CONSTRAINT personal_loan_applications_status_check;

ALTER TABLE personal_loan_applications
  ADD CONSTRAINT personal_loan_applications_status_check
    CHECK (status IN (
      'Draft',
      'Pending Verification',
      'Pending Approval',
      'Approved',
      'Rejected',
      'Returned for Correction',
      'Disbursed'
    ));

ALTER TABLE personal_loan_applications
  ADD COLUMN verification_status VARCHAR(32) NOT NULL DEFAULT 'Pending',
  ADD COLUMN verification_officer VARCHAR(200) NOT NULL DEFAULT 'Unassigned',
  ADD COLUMN verification_result TEXT NOT NULL DEFAULT 'Not reviewed',
  ADD COLUMN current_approval_level VARCHAR(100) NOT NULL DEFAULT 'Not started',
  ADD COLUMN assigned_approver VARCHAR(200) NOT NULL DEFAULT 'Unassigned';

CREATE SEQUENCE personal_loan_account_number_seq;

CREATE TABLE personal_loan_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_number VARCHAR(32) NOT NULL UNIQUE DEFAULT (
    'PLA-' || TO_CHAR(CURRENT_DATE, 'YYYY') || '-' ||
    LPAD(NEXTVAL('personal_loan_account_number_seq')::TEXT, 6, '0')
  ),
  application_id UUID NOT NULL UNIQUE
    REFERENCES personal_loan_applications(id) ON DELETE RESTRICT,
  loan_date DATE NOT NULL,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  interest NUMERIC(14, 2) NOT NULL CHECK (interest >= 0),
  payable NUMERIC(14, 2) NOT NULL CHECK (payable > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE personal_loan_installments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL
    REFERENCES personal_loan_accounts(id) ON DELETE RESTRICT,
  installment_number INTEGER NOT NULL CHECK (installment_number > 0),
  due_date DATE NOT NULL,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0
    CHECK (paid_amount >= 0 AND paid_amount <= amount),
  status VARCHAR(16) NOT NULL DEFAULT 'Pending'
    CHECK (status IN ('Pending', 'Partial', 'Paid')),
  UNIQUE (account_id, installment_number)
);

CREATE INDEX idx_personal_loan_installments_due
  ON personal_loan_installments (due_date, account_id)
  WHERE status <> 'Paid';

CREATE TABLE personal_loan_repayments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL
    REFERENCES personal_loan_accounts(id) ON DELETE RESTRICT,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  payment_method VARCHAR(24) NOT NULL
    CHECK (payment_method IN ('Cash', 'Bank transfer', 'UPI', 'Cheque')),
  reference VARCHAR(200),
  notes TEXT,
  received_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  received_by_name VARCHAR(200) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_personal_loan_repayments_account_date
  ON personal_loan_repayments (account_id, created_at DESC, id DESC);

-- Down Migration
DROP TABLE personal_loan_repayments;
DROP TABLE personal_loan_installments;
DROP TABLE personal_loan_accounts;
DROP SEQUENCE personal_loan_account_number_seq;

ALTER TABLE personal_loan_applications
  DROP COLUMN assigned_approver,
  DROP COLUMN current_approval_level,
  DROP COLUMN verification_result,
  DROP COLUMN verification_officer,
  DROP COLUMN verification_status;

ALTER TABLE personal_loan_applications
  DROP CONSTRAINT personal_loan_applications_status_check;

ALTER TABLE personal_loan_applications
  ADD CONSTRAINT personal_loan_applications_status_check
    CHECK (status IN (
      'Draft',
      'Pending Verification',
      'Pending Approval',
      'Approved',
      'Rejected',
      'Returned for Correction'
    ));
