-- Up Migration
UPDATE branches
SET is_active = TRUE, updated_at = NOW()
WHERE is_default = TRUE AND is_active = FALSE;

UPDATE branches AS candidate
SET is_default = TRUE, updated_at = NOW()
WHERE candidate.id = (
  SELECT id
  FROM branches
  WHERE is_active = TRUE
  ORDER BY created_at ASC, id ASC
  LIMIT 1
)
AND NOT EXISTS (
  SELECT 1
  FROM branches
  WHERE is_default = TRUE AND is_active = TRUE
);

INSERT INTO branches (code, name, is_default)
SELECT 'MAIN', 'Microfinance', TRUE
WHERE NOT EXISTS (
  SELECT 1
  FROM branches
  WHERE is_default = TRUE AND is_active = TRUE
)
ON CONFLICT (code) DO UPDATE
SET is_default = TRUE, is_active = TRUE, updated_at = NOW();

-- Down Migration
-- Keep this data repair when rolling back; removing the default could break member registration again.
SELECT 1;
