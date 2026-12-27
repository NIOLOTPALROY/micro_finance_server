-- Up Migration
-- The users table is shared with employees and admins. MemberRepository
-- supplies the active default only for member registrations.
ALTER TABLE users
  DROP CONSTRAINT users_registration_status_check,
  DROP CONSTRAINT users_member_status_check,
  ADD CONSTRAINT users_registration_status_check CHECK (registration_status IN (
    'active', 'draft', 'submitted', 'under_review', 'approved', 'rejected', 'inactive'
  )),
  ADD CONSTRAINT users_member_status_check CHECK (member_status IN (
    'active', 'draft', 'submitted', 'under_review', 'approved', 'rejected', 'inactive'
  ));

-- Only completed registrations previously saved as drafts in both fields.
UPDATE users
SET registration_status = 'active', member_status = 'active'
WHERE role = 'member' AND member_number IS NOT NULL
  AND registration_status = 'draft' AND member_status = 'draft'
  AND EXISTS (SELECT 1 FROM member_personal_information p WHERE p.user_id = users.id);

-- Down Migration
UPDATE users SET registration_status = 'draft' WHERE registration_status = 'active';
UPDATE users SET member_status = 'draft' WHERE member_status = 'active';

ALTER TABLE users
  DROP CONSTRAINT users_registration_status_check,
  DROP CONSTRAINT users_member_status_check,
  ADD CONSTRAINT users_registration_status_check CHECK (registration_status IN (
    'draft', 'submitted', 'under_review', 'kyc_pending', 'approved', 'rejected', 'inactive'
  )),
  ADD CONSTRAINT users_member_status_check CHECK (member_status IN (
    'draft', 'submitted', 'under_review', 'kyc_pending', 'approved', 'rejected', 'inactive'
  ));
