-- Up Migration
CREATE TABLE whatsapp_notification_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_member_id UUID NOT NULL
    REFERENCES users(id) ON DELETE RESTRICT,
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

-- Down Migration
DROP TABLE whatsapp_notification_outbox;
