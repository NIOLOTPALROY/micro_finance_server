-- Up Migration
CREATE SEQUENCE group_loan_application_number_seq;
CREATE SEQUENCE group_loan_account_number_seq;

SELECT setval(
  'group_loan_application_number_seq',
  COALESCE(MAX(substring(application_number FROM '^GLA-[0-9]{4}-([0-9]+)$')::BIGINT), 0) + 1,
  FALSE
)
FROM group_loan_applications;

SELECT setval(
  'group_loan_account_number_seq',
  COALESCE(MAX(substring(account_number FROM '^GLA-[0-9]{4}-([0-9]+)$')::BIGINT), 0) + 1,
  FALSE
)
FROM group_loan_accounts;

ALTER TABLE group_loan_accounts
  ALTER COLUMN account_number SET DEFAULT (
    'GLA-' || TO_CHAR((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY') || '-' ||
    LPAD(NEXTVAL('group_loan_account_number_seq')::TEXT, 6, '0')
  ),
  ADD COLUMN account_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN disbursed_at TIMESTAMPTZ,
  ADD COLUMN disbursed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN disbursed_by_name VARCHAR(200);

ALTER TABLE group_loan_applications
  ADD COLUMN verification_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN verification_by_name VARCHAR(200),
  ADD COLUMN verification_at TIMESTAMPTZ,
  ADD COLUMN application_decision_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN internal_notes JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(internal_notes) = 'array'),
  ADD COLUMN disbursement_decision VARCHAR(20)
    CHECK (disbursement_decision IS NULL OR disbursement_decision IN ('Approved', 'Rejected')),
  ADD COLUMN disbursement_decision_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN disbursement_decision_by_name VARCHAR(200),
  ADD COLUMN disbursement_decision_at TIMESTAMPTZ,
  ADD COLUMN disbursement_decision_note TEXT;

ALTER TABLE group_loan_installments
  ADD COLUMN principal_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (principal_amount >= 0),
  ADD COLUMN interest_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (interest_amount >= 0),
  ADD COLUMN principal_paid NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (principal_paid >= 0),
  ADD COLUMN interest_paid NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (interest_paid >= 0);

ALTER TABLE group_loan_repayments
  ADD COLUMN idempotency_key UUID;

CREATE UNIQUE INDEX idx_group_loan_repayments_idempotency
  ON group_loan_repayments(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE group_loan_member_allocations (
  account_id UUID NOT NULL REFERENCES group_loan_accounts(id) ON DELETE RESTRICT,
  member_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  principal NUMERIC(14, 2) NOT NULL CHECK (principal > 0),
  processing_fee NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (processing_fee >= 0),
  insurance_charge NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (insurance_charge >= 0),
  net_disbursement NUMERIC(14, 2) NOT NULL CHECK (net_disbursement >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, member_id)
);

CREATE TABLE group_loan_repayment_allocations (
  repayment_id UUID NOT NULL REFERENCES group_loan_repayments(id) ON DELETE RESTRICT,
  installment_id UUID NOT NULL REFERENCES group_loan_installments(id) ON DELETE RESTRICT,
  principal_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (principal_amount >= 0),
  interest_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (interest_amount >= 0),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (repayment_id, installment_id)
);

CREATE TABLE group_loan_application_activity (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id UUID NOT NULL REFERENCES group_loan_applications(id) ON DELETE CASCADE,
  action VARCHAR(100) NOT NULL,
  actor_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  actor_name VARCHAR(200) NOT NULL,
  previous_status VARCHAR(32),
  new_status VARCHAR(32),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_group_loan_activity_application_date
  ON group_loan_application_activity(application_id, created_at);

-- Down Migration
DROP TABLE group_loan_application_activity;
DROP TABLE group_loan_repayment_allocations;
DROP TABLE group_loan_member_allocations;
DROP INDEX idx_group_loan_repayments_idempotency;
ALTER TABLE group_loan_repayments DROP COLUMN idempotency_key;
ALTER TABLE group_loan_installments
  DROP COLUMN interest_paid,
  DROP COLUMN principal_paid,
  DROP COLUMN interest_amount,
  DROP COLUMN principal_amount;
ALTER TABLE group_loan_applications
  DROP COLUMN internal_notes,
  DROP COLUMN application_decision_by,
  DROP COLUMN disbursement_decision_note,
  DROP COLUMN disbursement_decision_at,
  DROP COLUMN disbursement_decision_by_name,
  DROP COLUMN disbursement_decision_by,
  DROP COLUMN disbursement_decision,
  DROP COLUMN verification_at,
  DROP COLUMN verification_by_name,
  DROP COLUMN verification_by;
ALTER TABLE group_loan_accounts
  DROP COLUMN disbursed_by_name,
  DROP COLUMN disbursed_by,
  DROP COLUMN disbursed_at,
  DROP COLUMN account_data,
  ALTER COLUMN account_number DROP DEFAULT;
DROP SEQUENCE group_loan_account_number_seq;
DROP SEQUENCE group_loan_application_number_seq;
