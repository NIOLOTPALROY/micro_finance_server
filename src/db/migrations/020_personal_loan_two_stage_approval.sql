-- Up Migration
ALTER TABLE personal_loan_applications
  DROP CONSTRAINT personal_loan_applications_status_check;

ALTER TABLE personal_loan_applications
  ADD COLUMN application_decision VARCHAR(16),
  ADD COLUMN application_decision_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN application_decision_by_name VARCHAR(200),
  ADD COLUMN application_decision_at TIMESTAMPTZ,
  ADD COLUMN application_decision_note TEXT,
  ADD COLUMN disbursement_decision VARCHAR(16),
  ADD COLUMN disbursement_decision_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN disbursement_decision_by_name VARCHAR(200),
  ADD COLUMN disbursement_decision_at TIMESTAMPTZ,
  ADD COLUMN disbursement_decision_note TEXT;

ALTER TABLE personal_loan_applications
  ADD CONSTRAINT personal_loan_applications_application_decision_check
    CHECK (application_decision IS NULL OR application_decision IN ('Accepted', 'Rejected')),
  ADD CONSTRAINT personal_loan_applications_disbursement_decision_check
    CHECK (disbursement_decision IS NULL OR disbursement_decision IN ('Approved', 'Rejected')),
  ADD CONSTRAINT personal_loan_applications_disbursement_rejection_note_check
    CHECK (disbursement_decision <> 'Rejected' OR NULLIF(BTRIM(disbursement_decision_note), '') IS NOT NULL),
  ADD CONSTRAINT personal_loan_applications_status_check
    CHECK (status IN (
      'Draft',
      'Pending Verification',
      'Pending Approval',
      'Approved',
      'Pending Disbursement',
      'Disbursement Rejected',
      'Rejected',
      'Returned for Correction',
      'Disbursed'
    ));

WITH legacy_decisions AS (
  SELECT pa.id,
         COALESCE(NULLIF(audit.actor, ''), NULLIF(pa.assigned_approver, 'Unassigned')) AS actor_name,
         audit.decided_at,
         reviewer.id AS reviewer_id
  FROM personal_loan_applications AS pa
  LEFT JOIN LATERAL (
    SELECT item->>'actor' AS actor,
           NULLIF(item->>'date', '')::timestamptz AS decided_at
    FROM jsonb_array_elements(pa.activity) AS item
    WHERE item->>'action' IN ('Application approved', 'Application accepted', 'Application rejected')
    ORDER BY NULLIF(item->>'date', '')::timestamptz DESC NULLS LAST
    LIMIT 1
  ) AS audit ON TRUE
  LEFT JOIN users AS reviewer
    ON reviewer.name = COALESCE(NULLIF(audit.actor, ''), NULLIF(pa.assigned_approver, 'Unassigned'))
  WHERE pa.status IN ('Approved', 'Rejected')
)
UPDATE personal_loan_applications AS pa
SET application_decision = CASE WHEN pa.status = 'Rejected' THEN 'Rejected' ELSE 'Accepted' END,
    application_decision_by_name = legacy_decisions.actor_name,
    application_decision_by = legacy_decisions.reviewer_id,
    application_decision_at = COALESCE(legacy_decisions.decided_at, pa.updated_at)
FROM legacy_decisions
WHERE pa.id = legacy_decisions.id;

UPDATE personal_loan_applications AS pa
SET status = 'Pending Disbursement'
WHERE pa.status = 'Approved'
  AND NOT EXISTS (
    SELECT 1 FROM personal_loan_accounts AS pla WHERE pla.application_id = pa.id
  );

UPDATE personal_loan_applications AS pa
SET status = 'Disbursed'
WHERE pa.status = 'Approved'
  AND EXISTS (
    SELECT 1 FROM personal_loan_accounts AS pla WHERE pla.application_id = pa.id
  );

WITH legacy_disbursements AS (
  SELECT pa.id,
         COALESCE(audit.actor, 'Unassigned') AS actor_name,
         audit.decided_at,
         reviewer.id AS reviewer_id,
         pla.created_at
  FROM personal_loan_applications AS pa
  JOIN personal_loan_accounts AS pla ON pla.application_id = pa.id
  LEFT JOIN LATERAL (
    SELECT item->>'actor' AS actor,
           NULLIF(item->>'date', '')::timestamptz AS decided_at
    FROM jsonb_array_elements(pa.activity) AS item
    WHERE item->>'action' = 'Loan disbursed'
    ORDER BY NULLIF(item->>'date', '')::timestamptz DESC NULLS LAST
    LIMIT 1
  ) AS audit ON TRUE
  LEFT JOIN users AS reviewer ON reviewer.name = audit.actor
  WHERE pa.status = 'Disbursed'
)
UPDATE personal_loan_applications AS pa
SET disbursement_decision = 'Approved',
    disbursement_decision_by_name = legacy_disbursements.actor_name,
    disbursement_decision_by = legacy_disbursements.reviewer_id,
    disbursement_decision_at = COALESCE(legacy_disbursements.decided_at, legacy_disbursements.created_at)
FROM legacy_disbursements
WHERE pa.id = legacy_disbursements.id;

-- Down Migration
ALTER TABLE personal_loan_applications
  DROP CONSTRAINT personal_loan_applications_status_check;

UPDATE personal_loan_applications
SET status = CASE status
  WHEN 'Pending Disbursement' THEN 'Approved'
  WHEN 'Disbursement Rejected' THEN 'Rejected'
  ELSE status
END;

ALTER TABLE personal_loan_applications
  DROP CONSTRAINT personal_loan_applications_application_decision_check,
  DROP CONSTRAINT personal_loan_applications_disbursement_decision_check,
  DROP CONSTRAINT personal_loan_applications_disbursement_rejection_note_check,
  DROP COLUMN disbursement_decision_note,
  DROP COLUMN disbursement_decision_at,
  DROP COLUMN disbursement_decision_by_name,
  DROP COLUMN disbursement_decision_by,
  DROP COLUMN disbursement_decision,
  DROP COLUMN application_decision_note,
  DROP COLUMN application_decision_at,
  DROP COLUMN application_decision_by_name,
  DROP COLUMN application_decision_by,
  DROP COLUMN application_decision;

ALTER TABLE personal_loan_applications
  ADD CONSTRAINT personal_loan_applications_status_check
    CHECK (status IN (
      'Draft',
      'Pending Verification',
      'Pending Approval',
      'Approved',
      'Rejected',
      'Returned for Correction',
      'Disbursed'
    ));
