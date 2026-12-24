-- Up Migration
DROP INDEX IF EXISTS idx_member_addresses_district;

ALTER TABLE member_addresses
  DROP COLUMN village_town,
  DROP COLUMN post_office,
  DROP COLUMN police_station,
  DROP COLUMN gram_panchayat_municipality,
  DROP COLUMN district,
  DROP COLUMN state,
  DROP COLUMN pin_code,
  DROP COLUMN residence_type,
  DROP COLUMN years_at_current_address,
  DROP COLUMN permanent_address,
  DROP COLUMN address_verification_status;

DROP TABLE member_financials;
DROP TABLE member_nominees;
DROP TABLE member_bank_accounts;
DROP TABLE member_assignments;

ALTER TABLE member_kyc
  DROP COLUMN address_proof_type,
  DROP COLUMN signature_reference,
  DROP COLUMN address_proof_file_reference;

ALTER TABLE member_verification_consents
  DROP COLUMN field_verification_status,
  DROP COLUMN residence_verification_status,
  DROP COLUMN income_verification_status,
  DROP COLUMN privacy_notice_accepted,
  DROP COLUMN communication_sms_consent,
  DROP COLUMN communication_call_consent,
  DROP COLUMN communication_consent_date,
  DROP COLUMN communication_consent_recorded_by,
  DROP COLUMN member_declaration_signed;

ALTER TABLE member_approvals
  DROP COLUMN internal_remarks,
  DROP COLUMN rejection_or_hold_reason;

-- Down Migration
ALTER TABLE member_addresses
  ADD COLUMN village_town VARCHAR(150),
  ADD COLUMN post_office VARCHAR(150),
  ADD COLUMN police_station VARCHAR(150),
  ADD COLUMN gram_panchayat_municipality VARCHAR(150),
  ADD COLUMN district VARCHAR(150),
  ADD COLUMN state VARCHAR(150),
  ADD COLUMN pin_code VARCHAR(20),
  ADD COLUMN residence_type VARCHAR(20),
  ADD COLUMN years_at_current_address NUMERIC(5, 2),
  ADD COLUMN permanent_address TEXT,
  ADD COLUMN address_verification_status VARCHAR(20) NOT NULL DEFAULT 'pending';

CREATE INDEX idx_member_addresses_district
  ON member_addresses (district);

CREATE TABLE member_financials (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  family_members_count INTEGER,
  earning_members_count INTEGER,
  dependents_count INTEGER,
  occupation VARCHAR(150),
  member_monthly_income NUMERIC(14, 2),
  spouse_occupation VARCHAR(150),
  spouse_monthly_income NUMERIC(14, 2),
  other_household_income NUMERIC(14, 2),
  monthly_household_expenses NUMERIC(14, 2),
  household_annual_income NUMERIC(14, 2),
  existing_loan_details TEXT,
  existing_monthly_loan_repayment NUMERIC(14, 2)
);

CREATE TABLE member_nominees (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  nominee_full_name VARCHAR(200),
  nominee_relationship VARCHAR(100),
  nominee_date_of_birth DATE,
  nominee_mobile_number VARCHAR(20),
  nominee_address TEXT
);

CREATE TABLE member_bank_accounts (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  account_holder_name VARCHAR(200),
  bank_name VARCHAR(150),
  bank_branch_name VARCHAR(150),
  ifsc_code VARCHAR(20),
  bank_account_type VARCHAR(30),
  bank_document_reference VARCHAR(512),
  bank_verification_status VARCHAR(20) NOT NULL DEFAULT 'pending'
);

CREATE TABLE member_assignments (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  center_name VARCHAR(150),
  group_name VARCHAR(150),
  field_officer_name VARCHAR(200),
  joining_date DATE,
  member_category VARCHAR(100),
  assigned_by UUID REFERENCES users(id) ON DELETE RESTRICT
);

ALTER TABLE member_kyc
  ADD COLUMN address_proof_type VARCHAR(100),
  ADD COLUMN signature_reference VARCHAR(512),
  ADD COLUMN address_proof_file_reference VARCHAR(512);

ALTER TABLE member_verification_consents
  ADD COLUMN field_verification_status VARCHAR(20) NOT NULL DEFAULT 'pending',
  ADD COLUMN residence_verification_status VARCHAR(20) NOT NULL DEFAULT 'pending',
  ADD COLUMN income_verification_status VARCHAR(20) NOT NULL DEFAULT 'pending',
  ADD COLUMN privacy_notice_accepted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN communication_sms_consent BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN communication_call_consent BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN communication_consent_date TIMESTAMPTZ,
  ADD COLUMN communication_consent_recorded_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN member_declaration_signed BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE member_approvals
  ADD COLUMN internal_remarks TEXT,
  ADD COLUMN rejection_or_hold_reason TEXT;
