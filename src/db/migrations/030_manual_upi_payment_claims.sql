-- Up Migration
CREATE TABLE personal_loan_upi_payment_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES personal_loan_accounts(id) ON DELETE RESTRICT,
  member_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  utr VARCHAR(200) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'Pending'
    CHECK (status IN ('Pending', 'Verified', 'Rejected')),
  payer_upi_id VARCHAR(200),
  payer_name VARCHAR(200),
  member_note VARCHAR(2000),
  reviewed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_by_name VARCHAR(200),
  reviewed_at TIMESTAMPTZ,
  rejection_reason VARCHAR(2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (utr)
);

CREATE INDEX idx_personal_loan_upi_claims_status_created
  ON personal_loan_upi_payment_claims (status, created_at DESC);
CREATE INDEX idx_personal_loan_upi_claims_member_created
  ON personal_loan_upi_payment_claims (member_id, created_at DESC);
CREATE INDEX idx_personal_loan_upi_claims_account_created
  ON personal_loan_upi_payment_claims (account_id, created_at DESC);

-- Down Migration
DROP TABLE personal_loan_upi_payment_claims;
