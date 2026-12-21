-- Up Migration
CREATE TABLE loan_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_number VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(200) NOT NULL,
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  meeting_day VARCHAR(20) NOT NULL,
  formed_on DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'Review required'
    CHECK (status IN ('Eligible', 'Review required', 'Inactive')),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE loan_group_members (
  group_id UUID NOT NULL REFERENCES loan_groups(id) ON DELETE CASCADE,
  member_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  is_leader BOOLEAN NOT NULL DEFAULT FALSE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (group_id, member_id)
);

CREATE TABLE group_loan_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_number VARCHAR(32) NOT NULL UNIQUE,
  group_id UUID NOT NULL REFERENCES loan_groups(id) ON DELETE RESTRICT,
  leader_member_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status VARCHAR(32) NOT NULL DEFAULT 'Draft'
    CHECK (status IN (
      'Draft', 'Pending Verification', 'Pending Approval', 'Approved',
      'Rejected', 'Returned for Correction', 'Pending Disbursement',
      'Disbursed', 'Disbursement Rejected'
    )),
  requested_amount NUMERIC(14, 2) NOT NULL CHECK (requested_amount >= 1000),
  purpose TEXT NOT NULL,
  application_date DATE NOT NULL,
  assigned_employee VARCHAR(200) NOT NULL DEFAULT 'Unassigned',
  application_data JSONB NOT NULL,
  verification_status VARCHAR(32) NOT NULL DEFAULT 'Pending',
  verification_officer VARCHAR(200) NOT NULL DEFAULT 'Unassigned',
  verification_result TEXT NOT NULL DEFAULT 'Not reviewed',
  current_approval_level VARCHAR(100) NOT NULL DEFAULT 'Not started',
  assigned_approver VARCHAR(200) NOT NULL DEFAULT 'Unassigned',
  application_decision VARCHAR(20),
  application_decision_by_name VARCHAR(200),
  application_decision_at TIMESTAMPTZ,
  application_decision_note TEXT,
  submitted_at TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE group_loan_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_number VARCHAR(32) NOT NULL UNIQUE,
  application_id UUID NOT NULL UNIQUE REFERENCES group_loan_applications(id) ON DELETE RESTRICT,
  loan_date DATE NOT NULL,
  principal NUMERIC(14, 2) NOT NULL CHECK (principal > 0),
  interest NUMERIC(14, 2) NOT NULL CHECK (interest >= 0),
  payable NUMERIC(14, 2) NOT NULL CHECK (payable > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE group_loan_installments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES group_loan_accounts(id) ON DELETE CASCADE,
  installment_number INTEGER NOT NULL CHECK (installment_number > 0),
  due_date DATE NOT NULL,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0
    CHECK (paid_amount >= 0 AND paid_amount <= amount),
  status VARCHAR(16) NOT NULL DEFAULT 'Pending'
    CHECK (status IN ('Pending', 'Partial', 'Paid')),
  UNIQUE (account_id, installment_number)
);

CREATE TABLE group_loan_repayments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES group_loan_accounts(id) ON DELETE RESTRICT,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  payment_method VARCHAR(24) NOT NULL
    CHECK (payment_method IN ('Cash', 'Bank transfer', 'UPI', 'Cheque')),
  reference VARCHAR(200),
  notes TEXT,
  received_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  received_by_name VARCHAR(200) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_loan_groups_branch ON loan_groups(branch_id, status);
CREATE INDEX idx_group_loan_applications_group_status
  ON group_loan_applications(group_id, status, created_at DESC);
CREATE INDEX idx_group_loan_accounts_application
  ON group_loan_accounts(application_id);
CREATE INDEX idx_group_loan_installments_due
  ON group_loan_installments(due_date, account_id)
  WHERE status <> 'Paid';

-- Down Migration
DROP TABLE group_loan_repayments;
DROP TABLE group_loan_installments;
DROP TABLE group_loan_accounts;
DROP TABLE group_loan_applications;
DROP TABLE loan_group_members;
DROP TABLE loan_groups;
