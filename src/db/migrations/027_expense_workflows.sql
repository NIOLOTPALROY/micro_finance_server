-- Up Migration
ALTER TABLE expense_categories
  ADD COLUMN parent_category_id VARCHAR(64)
    REFERENCES expense_categories(id) ON DELETE RESTRICT,
  ADD COLUMN monthly_budget NUMERIC(14, 2) NOT NULL DEFAULT 0
    CHECK (monthly_budget >= 0),
  ADD COLUMN annual_budget NUMERIC(14, 2) NOT NULL DEFAULT 0
    CHECK (annual_budget >= 0);

CREATE TABLE expense_category_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id VARCHAR(64) NOT NULL
    REFERENCES expense_categories(id) ON DELETE RESTRICT,
  actor_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  action VARCHAR(16) NOT NULL
    CHECK (action IN ('created', 'updated', 'deactivated')),
  changes JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_expense_category_events_history
  ON expense_category_events (category_id, created_at DESC);

CREATE TABLE recurring_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title VARCHAR(200) NOT NULL CHECK (length(btrim(title)) > 0),
  category_id VARCHAR(64) NOT NULL
    REFERENCES expense_categories(id) ON DELETE RESTRICT,
  vendor VARCHAR(200) NOT NULL CHECK (length(btrim(vendor)) > 0),
  location_type VARCHAR(20) NOT NULL
    CHECK (location_type IN ('Head Office', 'Branch')),
  branch_id UUID REFERENCES branches(id) ON DELETE RESTRICT,
  frequency VARCHAR(20) NOT NULL
    CHECK (frequency IN ('Monthly', 'Quarterly', 'Half-yearly', 'Yearly')),
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  next_due_date DATE NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'Active'
    CHECK (status IN ('Active', 'Paused')),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT recurring_expenses_location_branch_consistency CHECK (
    (location_type = 'Head Office' AND branch_id IS NULL) OR
    (location_type = 'Branch' AND branch_id IS NOT NULL)
  )
);

CREATE INDEX idx_recurring_expenses_status_due
  ON recurring_expenses (status, next_due_date);

CREATE TABLE expense_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id UUID NOT NULL REFERENCES expenses(id) ON DELETE RESTRICT,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  payment_method VARCHAR(32) NOT NULL
    CHECK (payment_method IN ('Bank transfer', 'Cheque', 'Cash', 'UPI', 'Card')),
  payment_reference VARCHAR(120) NOT NULL
    CHECK (length(btrim(payment_reference)) > 0),
  payment_date DATE NOT NULL,
  recorded_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO expense_payments (
  expense_id, amount, payment_method, payment_reference, payment_date,
  recorded_by, created_at
)
SELECT id, paid_amount, payment_method,
       COALESCE(NULLIF(payment_reference, ''), 'MIGRATED-' || expense_number),
       expense_date, created_by, created_at
FROM expenses
WHERE paid_amount > 0;

CREATE INDEX idx_expense_payments_expense_date
  ON expense_payments (expense_id, payment_date DESC, created_at DESC);
CREATE INDEX idx_expense_payments_date
  ON expense_payments (payment_date DESC);

-- Down Migration
DROP INDEX idx_expense_payments_date;
DROP INDEX idx_expense_payments_expense_date;
DROP TABLE expense_payments;
DROP INDEX idx_recurring_expenses_status_due;
DROP TABLE recurring_expenses;
DROP INDEX idx_expense_category_events_history;
DROP TABLE expense_category_events;
ALTER TABLE expense_categories
  DROP COLUMN annual_budget,
  DROP COLUMN monthly_budget,
  DROP COLUMN parent_category_id;
