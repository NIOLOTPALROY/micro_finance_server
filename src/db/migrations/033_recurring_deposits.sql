-- Up Migration
CREATE SEQUENCE rd_account_number_seq;

CREATE TABLE rd_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_number VARCHAR(32) NOT NULL UNIQUE DEFAULT (
    'RD-' || TO_CHAR((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY') || '-' ||
    LPAD(NEXTVAL('rd_account_number_seq')::TEXT, 6, '0')
  ),
  member_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  product_name VARCHAR(200) NOT NULL DEFAULT 'Term Deposit (RD)',
  installment_amount NUMERIC(14, 2) NOT NULL CHECK (installment_amount >= 100),
  frequency VARCHAR(16) NOT NULL CHECK (frequency IN ('Daily', 'Weekly', 'Monthly', 'Yearly')),
  annual_rate NUMERIC(7, 4) NOT NULL CHECK (annual_rate >= 0 AND annual_rate <= 30),
  tenure_periods INTEGER NOT NULL CHECK (tenure_periods BETWEEN 1 AND 1000),
  lock_period INTEGER NOT NULL DEFAULT 0 CHECK (lock_period BETWEEN 0 AND 1000),
  lock_period_frequency VARCHAR(16) NOT NULL CHECK (lock_period_frequency IN ('Daily', 'Weekly', 'Monthly', 'Yearly')),
  grace_period_days INTEGER NOT NULL DEFAULT 0 CHECK (grace_period_days BETWEEN 0 AND 30),
  start_date DATE NOT NULL,
  maturity_date DATE NOT NULL,
  maturity_amount NUMERIC(14, 2) NOT NULL,
  interest_earned NUMERIC(14, 2) NOT NULL,
  paid_installments INTEGER NOT NULL DEFAULT 0,
  collected_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  collected_by_name VARCHAR(200),
  status VARCHAR(16) NOT NULL DEFAULT 'Active'
    CHECK (status IN ('Draft', 'Active', 'Overdue', 'Matured', 'Closed')),
  payout_amount NUMERIC(14, 2),
  payout_reference VARCHAR(200),
  closed_at TIMESTAMPTZ,
  closed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  closed_by_name VARCHAR(200),
  closure_reason VARCHAR(2000),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE rd_nominees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL UNIQUE REFERENCES rd_accounts(id) ON DELETE CASCADE,
  name VARCHAR(200) NOT NULL,
  relationship VARCHAR(40) NOT NULL,
  date_of_birth DATE NOT NULL,
  proof_type VARCHAR(40) NOT NULL,
  proof_reference VARCHAR(512)
);

CREATE TABLE rd_installments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES rd_accounts(id) ON DELETE CASCADE,
  installment_number INTEGER NOT NULL,
  due_date DATE NOT NULL,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  collected_amount NUMERIC(14, 2) NOT NULL DEFAULT 0
    CHECK (collected_amount >= 0 AND collected_amount <= amount),
  status VARCHAR(16) NOT NULL DEFAULT 'Due'
    CHECK (status IN ('Due', 'Overdue', 'Collected')),
  collected_at TIMESTAMPTZ,
  UNIQUE (account_id, installment_number),
  UNIQUE (account_id, due_date)
);

CREATE TABLE rd_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES rd_accounts(id) ON DELETE RESTRICT,
  installment_id UUID REFERENCES rd_installments(id) ON DELETE RESTRICT,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  payment_method VARCHAR(24) NOT NULL
    CHECK (payment_method IN ('Cash', 'Bank transfer', 'UPI', 'Cheque')),
  reference VARCHAR(200),
  idempotency_key UUID NOT NULL UNIQUE,
  received_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  received_by_name VARCHAR(200) NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE rd_closures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL UNIQUE REFERENCES rd_accounts(id) ON DELETE RESTRICT,
  closure_type VARCHAR(16) NOT NULL CHECK (closure_type IN ('Maturity', 'Early')),
  payout_amount NUMERIC(14, 2) NOT NULL CHECK (payout_amount >= 0),
  payout_reference VARCHAR(200) NOT NULL,
  reason VARCHAR(2000),
  closed_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  closed_by_name VARCHAR(200) NOT NULL,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_rd_accounts_member_status ON rd_accounts(member_id, status);
CREATE INDEX idx_rd_accounts_branch_status ON rd_accounts(branch_id, status);
CREATE INDEX idx_rd_accounts_maturity ON rd_accounts(maturity_date, status);
CREATE INDEX idx_rd_installments_account_due ON rd_installments(account_id, due_date);
CREATE INDEX idx_rd_payments_account_date ON rd_payments(account_id, received_at DESC);

-- Down Migration
DROP TABLE rd_closures;
DROP TABLE rd_payments;
DROP TABLE rd_installments;
DROP TABLE rd_nominees;
DROP TABLE rd_accounts;
DROP SEQUENCE rd_account_number_seq;
