-- Up Migration
ALTER TABLE loan_groups
  ADD COLUMN center VARCHAR(100),
  ADD COLUMN meeting_time VARCHAR(20),
  ADD COLUMN meeting_place VARCHAR(200),
  ADD COLUMN treasurer_member_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN assigned_agent_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN assigned_agent_name VARCHAR(200);

ALTER TABLE loan_group_members
  ADD COLUMN is_treasurer BOOLEAN NOT NULL DEFAULT FALSE;

-- Down Migration
ALTER TABLE loan_group_members DROP COLUMN is_treasurer;
ALTER TABLE loan_groups
  DROP COLUMN assigned_agent_name,
  DROP COLUMN assigned_agent_id,
  DROP COLUMN treasurer_member_id,
  DROP COLUMN meeting_place,
  DROP COLUMN meeting_time,
  DROP COLUMN center;
