-- Up Migration
CREATE INDEX idx_personal_loan_repayments_created_at
  ON personal_loan_repayments (created_at DESC, id DESC);

-- Down Migration
DROP INDEX idx_personal_loan_repayments_created_at;
