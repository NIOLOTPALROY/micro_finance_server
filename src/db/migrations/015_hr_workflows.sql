-- Up Migration
CREATE SEQUENCE hr_offer_letter_number_seq START WITH 1;
CREATE SEQUENCE hr_joining_letter_number_seq START WITH 1;

CREATE TABLE hr_offer_letters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_number VARCHAR(40) NOT NULL UNIQUE DEFAULT (
    'OFR-' || TO_CHAR(CURRENT_DATE, 'YYYY') || '-' ||
    LPAD(NEXTVAL('hr_offer_letter_number_seq')::TEXT, 6, '0')
  ),
  employee_id UUID REFERENCES employee_profiles(employee_id) ON DELETE SET NULL,
  candidate_name VARCHAR(200) NOT NULL,
  candidate_email VARCHAR(255),
  mobile_number VARCHAR(30),
  designation VARCHAR(120) NOT NULL,
  department VARCHAR(120) NOT NULL,
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  issue_date DATE NOT NULL,
  joining_date DATE NOT NULL,
  offered_salary NUMERIC(14, 2) CHECK (offered_salary IS NULL OR offered_salary >= 0),
  status VARCHAR(20) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'accepted', 'declined', 'withdrawn')),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (joining_date >= issue_date)
);

CREATE INDEX idx_hr_offer_letters_status_created
  ON hr_offer_letters (status, created_at DESC);
CREATE INDEX idx_hr_offer_letters_employee
  ON hr_offer_letters (employee_id);

CREATE TABLE hr_joining_letters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  letter_number VARCHAR(40) NOT NULL UNIQUE DEFAULT (
    'JOIN-' || TO_CHAR(CURRENT_DATE, 'YYYY') || '-' ||
    LPAD(NEXTVAL('hr_joining_letter_number_seq')::TEXT, 6, '0')
  ),
  employee_id UUID NOT NULL REFERENCES employee_profiles(employee_id) ON DELETE RESTRICT,
  issue_date DATE NOT NULL,
  joining_date DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'issued'
    CHECK (status IN ('issued', 'acknowledged')),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (employee_id, issue_date),
  CHECK (joining_date >= issue_date)
);

CREATE INDEX idx_hr_joining_letters_employee
  ON hr_joining_letters (employee_id, issue_date DESC);

CREATE TABLE hr_attendance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES employee_profiles(employee_id) ON DELETE RESTRICT,
  attendance_date DATE NOT NULL,
  status VARCHAR(20) NOT NULL
    CHECK (status IN ('present', 'absent', 'half_day', 'holiday', 'weekly_off')),
  check_in TIME,
  check_out TIME,
  notes VARCHAR(1000),
  marked_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (employee_id, attendance_date),
  CHECK (check_in IS NULL OR check_out IS NULL OR check_out > check_in)
);

CREATE INDEX idx_hr_attendance_date_status
  ON hr_attendance (attendance_date, status);
CREATE INDEX idx_hr_attendance_employee_date
  ON hr_attendance (employee_id, attendance_date DESC);

CREATE TABLE hr_leave_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES employee_profiles(employee_id) ON DELETE RESTRICT,
  leave_type VARCHAR(80) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days NUMERIC(4, 1) NOT NULL CHECK (days > 0),
  reason VARCHAR(2000) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  review_note VARCHAR(2000),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_date >= start_date),
  CHECK (
    (status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR
    (status IN ('approved', 'rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  )
);

CREATE INDEX idx_hr_leave_requests_status_start
  ON hr_leave_requests (status, start_date DESC);
CREATE INDEX idx_hr_leave_requests_employee
  ON hr_leave_requests (employee_id, start_date DESC);

CREATE TABLE hr_salary_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES employee_profiles(employee_id) ON DELETE RESTRICT,
  salary_method VARCHAR(30) NOT NULL
    CHECK (salary_method IN ('fixed_monthly', 'attendance_based')),
  basic_salary NUMERIC(14, 2) NOT NULL CHECK (basic_salary >= 0),
  allowances JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(allowances) = 'array'),
  deductions JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(deductions) = 'array'),
  effective_date DATE NOT NULL,
  notes VARCHAR(2000),
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (employee_id, effective_date)
);

CREATE INDEX idx_hr_salary_records_employee_effective
  ON hr_salary_records (employee_id, effective_date DESC);

CREATE TABLE hr_salary_slips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES employee_profiles(employee_id) ON DELETE RESTRICT,
  salary_record_id UUID NOT NULL REFERENCES hr_salary_records(id) ON DELETE RESTRICT,
  salary_month DATE NOT NULL,
  basic_salary NUMERIC(14, 2) NOT NULL CHECK (basic_salary >= 0),
  allowances JSONB NOT NULL CHECK (jsonb_typeof(allowances) = 'array'),
  deductions JSONB NOT NULL CHECK (jsonb_typeof(deductions) = 'array'),
  gross_salary NUMERIC(14, 2) NOT NULL CHECK (gross_salary >= 0),
  net_salary NUMERIC(14, 2) NOT NULL CHECK (net_salary >= 0),
  paid_days NUMERIC(4, 1) NOT NULL DEFAULT 0 CHECK (paid_days >= 0),
  payment_status VARCHAR(20) NOT NULL DEFAULT 'draft'
    CHECK (payment_status IN ('draft', 'approved', 'paid')),
  payment_date DATE,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (employee_id, salary_month),
  CHECK (EXTRACT(DAY FROM salary_month) = 1),
  CHECK ((payment_status = 'paid') = (payment_date IS NOT NULL))
);

CREATE INDEX idx_hr_salary_slips_month_status
  ON hr_salary_slips (salary_month, payment_status);

-- Down Migration
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM hr_offer_letters)
    OR EXISTS (SELECT 1 FROM hr_joining_letters)
    OR EXISTS (SELECT 1 FROM hr_attendance)
    OR EXISTS (SELECT 1 FROM hr_leave_requests)
    OR EXISTS (SELECT 1 FROM hr_salary_records)
    OR EXISTS (SELECT 1 FROM hr_salary_slips) THEN
    RAISE EXCEPTION
      'Cannot roll back HR workflows while HR records exist';
  END IF;
END;
$$;

DROP INDEX idx_hr_salary_slips_month_status;
DROP TABLE hr_salary_slips;
DROP INDEX idx_hr_salary_records_employee_effective;
DROP TABLE hr_salary_records;
DROP INDEX idx_hr_leave_requests_employee;
DROP INDEX idx_hr_leave_requests_status_start;
DROP TABLE hr_leave_requests;
DROP INDEX idx_hr_attendance_employee_date;
DROP INDEX idx_hr_attendance_date_status;
DROP TABLE hr_attendance;
DROP INDEX idx_hr_joining_letters_employee;
DROP TABLE hr_joining_letters;
DROP INDEX idx_hr_offer_letters_employee;
DROP INDEX idx_hr_offer_letters_status_created;
DROP TABLE hr_offer_letters;
DROP SEQUENCE hr_joining_letter_number_seq;
DROP SEQUENCE hr_offer_letter_number_seq;
