-- Up Migration
ALTER TABLE recurring_expenses
  ADD COLUMN payment_method VARCHAR(32) NOT NULL DEFAULT 'Bank transfer'
    CHECK (payment_method IN ('Bank transfer', 'Cheque', 'Cash', 'UPI', 'Card'));

ALTER TABLE recurring_expenses
  ALTER COLUMN payment_method DROP DEFAULT;

-- Down Migration
ALTER TABLE recurring_expenses
  DROP COLUMN payment_method;
