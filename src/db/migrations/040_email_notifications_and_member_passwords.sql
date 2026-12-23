-- Up Migration
CREATE TABLE email_notification_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id UUID NOT NULL
    REFERENCES users(id) ON DELETE CASCADE,
  notification_type VARCHAR(40) NOT NULL
    CHECK (notification_type IN (
      'loan_application_accepted',
      'loan_disbursed',
      'payment_due_reminder'
    )),
  reference_id UUID NOT NULL,
  event_key VARCHAR(160) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'sent', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_until TIMESTAMPTZ,
  last_error_code VARCHAR(100),
  last_error_message VARCHAR(500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ,
  UNIQUE (notification_type, event_key)
);

CREATE INDEX idx_email_notification_outbox_pending
  ON email_notification_outbox (next_attempt_at, created_at)
  WHERE status IN ('pending', 'processing');

DROP TABLE IF EXISTS whatsapp_delivery_logs;
DROP TABLE IF EXISTS whatsapp_notification_outbox;
DROP TABLE IF EXISTS member_activation_otps;
DROP TABLE IF EXISTS member_login_otps;

ALTER TABLE member_verification_consents
  DROP COLUMN IF EXISTS communication_whatsapp_consent;

-- Down Migration
DROP TABLE email_notification_outbox;

ALTER TABLE member_verification_consents
  ADD COLUMN communication_whatsapp_consent BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE whatsapp_notification_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_member_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  notification_type VARCHAR(40) NOT NULL
    CHECK (notification_type IN (
      'loan_application_accepted',
      'loan_disbursed',
      'payment_due_reminder'
    )),
  reference_id UUID NOT NULL,
  event_key VARCHAR(160) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'skipped')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_until TIMESTAMPTZ,
  provider_message_id VARCHAR(255),
  last_error_code VARCHAR(100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ,
  UNIQUE (notification_type, event_key)
);

CREATE INDEX idx_whatsapp_notification_outbox_pending
  ON whatsapp_notification_outbox (next_attempt_at, created_at)
  WHERE status IN ('pending', 'processing');

CREATE TABLE whatsapp_delivery_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  outbox_id UUID UNIQUE
    REFERENCES whatsapp_notification_outbox(id) ON DELETE SET NULL,
  recipient_member_id UUID REFERENCES users(id) ON DELETE SET NULL,
  notification_type VARCHAR(40) NOT NULL,
  status VARCHAR(16) NOT NULL,
  template_name VARCHAR(120),
  template_parameters JSONB NOT NULL DEFAULT '[]'::jsonb,
  provider_message_id VARCHAR(255),
  last_error_code VARCHAR(100),
  last_error_message VARCHAR(500),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ
);

CREATE TABLE member_activation_otps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_salt CHAR(32) NOT NULL,
  code_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE member_login_otps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_salt CHAR(32) NOT NULL,
  code_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
