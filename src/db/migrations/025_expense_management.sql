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
      'personal_loans.approve',
      'expenses.read',
      'expenses.create',
      'expenses.update',
      'expenses.approve'
    ));

CREATE TABLE expense_categories (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(120) NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO expense_categories (id, name, description) VALUES
  ('office-rent', 'Office Rent', 'Office premises rent and lease expenses.'),
  ('employee-expenses', 'Employee Expenses', 'Employee-related operating expenses.'),
  ('electricity', 'Electricity', 'Electricity and power utility bills.'),
  ('internet', 'Internet', 'Internet and network connectivity expenses.'),
  ('software-hosting', 'Software & Hosting', 'Software subscriptions and hosting services.'),
  ('office-equipment', 'Office Equipment', 'Office equipment purchases and rentals.'),
  ('stationery', 'Stationery', 'Office stationery and consumables.'),
  ('travel', 'Travel', 'Business travel and local transportation expenses.'),
  ('marketing', 'Marketing', 'Marketing and promotional expenses.'),
  ('legal-professional', 'Legal & Professional', 'Legal and professional service expenses.'),
  ('bank-charges', 'Bank Charges', 'Banking and payment processing charges.'),
  ('maintenance', 'Maintenance', 'Office and equipment maintenance expenses.'),
  ('miscellaneous', 'Miscellaneous', 'Other approved operating expenses.');

CREATE SEQUENCE expense_number_seq;

CREATE TABLE expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_number VARCHAR(32) NOT NULL UNIQUE DEFAULT (
    'EXP-' || TO_CHAR(CURRENT_DATE, 'YYYY') || '-' ||
    LPAD(NEXTVAL('expense_number_seq')::TEXT, 6, '0')
  ),
  title VARCHAR(200) NOT NULL CHECK (length(btrim(title)) > 0),
  category_id VARCHAR(64) NOT NULL
    REFERENCES expense_categories(id) ON DELETE RESTRICT,
  expense_date DATE NOT NULL,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  gst_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (gst_amount >= 0),
  approved_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (approved_amount >= 0),
  paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  payment_method VARCHAR(32) NOT NULL
    CHECK (payment_method IN ('Bank transfer', 'Cheque', 'Cash', 'UPI', 'Card')),
  payment_reference VARCHAR(120),
  invoice_number VARCHAR(120),
  location_type VARCHAR(20) NOT NULL
    CHECK (location_type IN ('Head Office', 'Branch')),
  branch_id UUID REFERENCES branches(id) ON DELETE RESTRICT,
  vendor VARCHAR(200),
  receipt_file_key TEXT,
  receipt_file_name VARCHAR(255),
  description TEXT,
  notes TEXT,
  approval_status VARCHAR(32) NOT NULL DEFAULT 'Pending'
    CHECK (approval_status IN (
      'Pending', 'Approved', 'Rejected', 'Returned for correction'
    )),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approver_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  approval_date TIMESTAMPTZ,
  approval_remarks TEXT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT expenses_location_branch_consistency CHECK (
    (location_type = 'Head Office' AND branch_id IS NULL) OR
    (location_type = 'Branch' AND branch_id IS NOT NULL)
  ),
  CONSTRAINT expenses_paid_amount_limit CHECK (paid_amount <= approved_amount),
  CONSTRAINT expenses_receipt_consistency CHECK (
    (receipt_file_key IS NULL AND receipt_file_name IS NULL) OR
    (receipt_file_key IS NOT NULL AND receipt_file_name IS NOT NULL)
  )
);

CREATE TABLE expense_receipt_uploads (
  object_key TEXT PRIMARY KEY,
  uploaded_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  content_type VARCHAR(100) NOT NULL
    CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  content_length BIGINT NOT NULL CHECK (content_length > 0),
  original_file_name VARCHAR(255) NOT NULL,
  expense_id UUID UNIQUE REFERENCES expenses(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE expense_workflow_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id UUID NOT NULL REFERENCES expenses(id) ON DELETE RESTRICT,
  actor_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  action VARCHAR(32) NOT NULL
    CHECK (action IN (
      'submitted', 'resubmitted', 'approved', 'rejected',
      'returned_for_correction'
    )),
  previous_status VARCHAR(32),
  new_status VARCHAR(32) NOT NULL
    CHECK (new_status IN (
      'Pending', 'Approved', 'Rejected', 'Returned for correction'
    )),
  remarks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_expenses_list
  ON expenses (expense_date DESC, created_at DESC);
CREATE INDEX idx_expenses_status_created
  ON expenses (approval_status, submitted_at DESC);
CREATE INDEX idx_expenses_branch_category_date
  ON expenses (branch_id, category_id, expense_date DESC);
CREATE INDEX idx_expense_workflow_events_expense
  ON expense_workflow_events (expense_id, created_at DESC);

-- Down Migration
DROP INDEX idx_expense_workflow_events_expense;
DROP INDEX idx_expenses_branch_category_date;
DROP INDEX idx_expenses_status_created;
DROP INDEX idx_expenses_list;
DROP TABLE expense_workflow_events;
DROP TABLE expense_receipt_uploads;
DROP TABLE expenses;
DROP SEQUENCE expense_number_seq;
DROP TABLE expense_categories;

DELETE FROM employee_permissions
WHERE permission LIKE 'expenses.%';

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
