-- Up Migration
ALTER TABLE member_kyc
  ADD COLUMN signature_reference VARCHAR(512),
  ADD COLUMN address_proof_file_reference VARCHAR(512),
  ADD COLUMN id_proof_reference VARCHAR(512);

UPDATE member_kyc AS kyc
SET kyc_document_references = (
  SELECT COALESCE(
    jsonb_agg(reference ORDER BY first_position),
    '[]'::jsonb
  )
  FROM (
    SELECT reference, MIN(position) AS first_position
    FROM jsonb_array_elements_text(kyc.kyc_document_references)
      WITH ORDINALITY AS existing(reference, position)
    GROUP BY reference
  ) AS unique_references
);

-- Down Migration
ALTER TABLE member_kyc
  DROP COLUMN signature_reference,
  DROP COLUMN address_proof_file_reference,
  DROP COLUMN id_proof_reference;
