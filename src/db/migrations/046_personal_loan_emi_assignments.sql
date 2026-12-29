-- Up Migration
ALTER TABLE personal_loan_applications
  ADD COLUMN assigned_employee_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE personal_loan_accounts
  ADD COLUMN collector_id UUID REFERENCES users(id) ON DELETE RESTRICT;

-- Older clients only stored a display name. Never guess between namesakes,
-- including former employees, or transfer access on a later name change.
WITH unique_officers AS (
  SELECT lower(btrim(name)) AS officer, (array_agg(id))[1] AS id
  FROM users
  WHERE role = 'employee' AND lower(btrim(name)) NOT IN ('', 'admin', 'unassigned')
  GROUP BY lower(btrim(name))
  HAVING count(*) = 1
)
UPDATE personal_loan_applications pa
SET assigned_employee_id = u.id
FROM unique_officers u
WHERE lower(btrim(pa.assigned_employee)) = u.officer;

CREATE INDEX personal_loan_officer_idx ON personal_loan_applications(assigned_employee_id)
  WHERE assigned_employee_id IS NOT NULL;
CREATE INDEX personal_loan_collector_idx ON personal_loan_accounts(collector_id)
  WHERE collector_id IS NOT NULL;

-- Down Migration
ALTER TABLE personal_loan_accounts DROP COLUMN collector_id;
ALTER TABLE personal_loan_applications DROP COLUMN assigned_employee_id;
