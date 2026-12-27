-- Up Migration
-- Keep historical decisions and file references. New document records have no workflow.
ALTER TABLE member_kyc
  ALTER COLUMN kyc_status DROP DEFAULT,
  ALTER COLUMN kyc_status DROP NOT NULL,
  ALTER COLUMN kyc_approval_status DROP DEFAULT,
  ALTER COLUMN kyc_approval_status DROP NOT NULL;

-- A pending member registration is still unapproved.
UPDATE users
SET registration_status = CASE WHEN registration_status = 'kyc_pending'
                               THEN 'under_review' ELSE registration_status END,
    member_status = CASE WHEN member_status = 'kyc_pending'
                         THEN 'under_review' ELSE member_status END
WHERE role = 'member'
  AND (registration_status = 'kyc_pending' OR member_status = 'kyc_pending');

-- The old group creation flow assigned review when a member lacked verification.
-- Release those groups once, leaving inactive groups and separate review holds alone.
UPDATE loan_groups AS g
SET status = 'Eligible'
WHERE g.status = 'Review required'
  AND EXISTS (
    SELECT 1
    FROM loan_group_members AS gm
    LEFT JOIN member_kyc AS k ON k.user_id = gm.member_id
    WHERE gm.group_id = g.id AND k.kyc_status IS DISTINCT FROM 'verified'
  );

-- Down Migration
-- Do not overwrite subsequent membership, registration or loan decisions.
UPDATE member_kyc
SET kyc_status = COALESCE(kyc_status, 'pending'),
    kyc_approval_status = COALESCE(kyc_approval_status, 'pending')
WHERE kyc_status IS NULL OR kyc_approval_status IS NULL;

ALTER TABLE member_kyc
  ALTER COLUMN kyc_status SET DEFAULT 'pending',
  ALTER COLUMN kyc_status SET NOT NULL,
  ALTER COLUMN kyc_approval_status SET DEFAULT 'pending',
  ALTER COLUMN kyc_approval_status SET NOT NULL;
