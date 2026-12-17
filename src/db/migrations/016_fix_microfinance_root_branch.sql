-- Up Migration
UPDATE branches
SET is_default = FALSE, updated_at = NOW()
WHERE code <> 'MAIN' AND is_default = TRUE;

INSERT INTO branches (code, name, is_default, is_active)
VALUES ('MAIN', 'Microfinance', TRUE, TRUE)
ON CONFLICT (code) DO UPDATE
SET name = 'Microfinance',
    is_default = TRUE,
    is_active = TRUE,
    updated_at = NOW();

ALTER TABLE branches
  ADD CONSTRAINT branches_microfinance_root_default
  CHECK (
    (code = 'MAIN' AND name = 'Microfinance' AND is_default = TRUE AND is_active = TRUE)
    OR (code <> 'MAIN' AND is_default = FALSE)
  );

-- Down Migration
ALTER TABLE branches
  DROP CONSTRAINT branches_microfinance_root_default;
