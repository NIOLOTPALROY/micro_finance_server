-- Up Migration
CREATE SEQUENCE employee_number_seq START WITH 1;

CREATE TABLE employee_profiles (
  employee_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  employee_number VARCHAR(30) NOT NULL UNIQUE
    DEFAULT ('EMP-' || TO_CHAR(nextval('employee_number_seq'), 'FM000000')),
  first_name VARCHAR(100) NOT NULL,
  last_name VARCHAR(100) NOT NULL DEFAULT '',
  date_of_birth DATE,
  gender VARCHAR(50),
  mobile_number VARCHAR(20),
  emergency_contact VARCHAR(20),
  present_address TEXT,
  permanent_address TEXT,
  state VARCHAR(150),
  district VARCHAR(150),
  pin_code VARCHAR(20),
  joining_date DATE,
  department VARCHAR(100),
  designation VARCHAR(100),
  reporting_manager VARCHAR(255),
  employment_type VARCHAR(50),
  probation_period VARCHAR(100)
);

INSERT INTO employee_profiles (employee_id, first_name, last_name)
SELECT
  id,
  COALESCE(NULLIF(split_part(btrim(name), ' ', 1), ''), 'Employee'),
  COALESCE(NULLIF(regexp_replace(btrim(name), '^\S+\s*', ''), ''), '')
FROM users
WHERE role = 'employee';

CREATE INDEX idx_employee_profiles_department
  ON employee_profiles (department);

-- Down Migration
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM employee_profiles) THEN
    RAISE EXCEPTION
      'Cannot roll back employee profiles while employee profiles exist';
  END IF;
END;
$$;

DROP INDEX idx_employee_profiles_department;
DROP TABLE employee_profiles;
DROP SEQUENCE employee_number_seq;
