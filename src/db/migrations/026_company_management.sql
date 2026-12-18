-- Up Migration
CREATE TABLE company_directors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(150) NOT NULL CHECK (length(btrim(name)) > 0),
  designation VARCHAR(40) NOT NULL
    CHECK (designation IN ('Managing Director', 'Director')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_company_directors_active_name
  ON company_directors (is_active, name);

CREATE TABLE company_capital_contributions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  director_id UUID NOT NULL REFERENCES company_directors(id) ON DELETE RESTRICT,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  contribution_date DATE NOT NULL,
  contribution_type VARCHAR(80) NOT NULL
    CHECK (contribution_type IN ('Share capital', 'Other legally approved category')),
  bank_transaction_reference VARCHAR(120) NOT NULL
    CHECK (length(btrim(bank_transaction_reference)) > 0),
  payment_method VARCHAR(40) NOT NULL
    CHECK (payment_method IN ('Bank transfer', 'Cheque', 'Other approved method')),
  supporting_document_reference VARCHAR(512),
  verification_status VARCHAR(16) NOT NULL DEFAULT 'Pending'
    CHECK (verification_status IN ('Pending', 'Verified', 'Rejected')),
  remarks TEXT,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  verified_by UUID REFERENCES users(id) ON DELETE RESTRICT,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT company_contribution_verification_consistency CHECK (
    (verification_status = 'Pending' AND verified_by IS NULL AND verified_at IS NULL)
    OR
    (verification_status <> 'Pending' AND verified_by IS NOT NULL AND verified_at IS NOT NULL)
  )
);

CREATE INDEX idx_company_contributions_director_status_date
  ON company_capital_contributions (director_id, verification_status, contribution_date DESC);
CREATE INDEX idx_company_contributions_status_date
  ON company_capital_contributions (verification_status, contribution_date DESC);

CREATE TABLE company_contribution_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contribution_id UUID NOT NULL
    REFERENCES company_capital_contributions(id) ON DELETE RESTRICT,
  actor_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  previous_status VARCHAR(16)
    CHECK (previous_status IS NULL OR previous_status IN ('Pending', 'Verified', 'Rejected')),
  new_status VARCHAR(16) NOT NULL
    CHECK (new_status IN ('Pending', 'Verified', 'Rejected')),
  remarks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_company_contribution_events_history
  ON company_contribution_events (contribution_id, created_at DESC);

-- Down Migration
DROP INDEX idx_company_contribution_events_history;
DROP TABLE company_contribution_events;
DROP INDEX idx_company_contributions_status_date;
DROP INDEX idx_company_contributions_director_status_date;
DROP TABLE company_capital_contributions;
DROP INDEX idx_company_directors_active_name;
DROP TABLE company_directors;
