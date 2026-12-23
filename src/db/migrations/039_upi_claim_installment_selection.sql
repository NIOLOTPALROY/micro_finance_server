-- Up Migration
ALTER TABLE personal_loan_upi_payment_claims
  ADD COLUMN selected_installment_number INTEGER
    CHECK (selected_installment_number IS NULL OR selected_installment_number > 0);

-- Down Migration
ALTER TABLE personal_loan_upi_payment_claims
  DROP COLUMN selected_installment_number;
