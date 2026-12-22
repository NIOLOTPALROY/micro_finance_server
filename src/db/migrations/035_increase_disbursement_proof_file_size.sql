-- Up Migration
ALTER TABLE personal_loan_disbursement_proofs
  DROP CONSTRAINT personal_loan_disbursement_proofs_file_size_check,
  ADD CONSTRAINT personal_loan_disbursement_proofs_file_size_check
    CHECK (file_size > 0 AND file_size <= 20971520);

-- Down Migration
ALTER TABLE personal_loan_disbursement_proofs
  DROP CONSTRAINT personal_loan_disbursement_proofs_file_size_check,
  ADD CONSTRAINT personal_loan_disbursement_proofs_file_size_check
    CHECK (file_size > 0 AND file_size <= 10485760);
