-- Up Migration
ALTER TABLE users
  ADD COLUMN registered_by_employee_id UUID
    REFERENCES employee_profiles(employee_id) ON DELETE SET NULL;

CREATE INDEX idx_users_member_registration_agent
  ON users (registered_by_employee_id)
  WHERE role = 'member' AND registered_by_employee_id IS NOT NULL;

-- Down Migration
DROP INDEX idx_users_member_registration_agent;
ALTER TABLE users
  DROP COLUMN registered_by_employee_id;
