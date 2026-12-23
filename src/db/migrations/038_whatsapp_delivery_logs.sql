-- Up Migration
CREATE TABLE whatsapp_delivery_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  outbox_id UUID UNIQUE
    REFERENCES whatsapp_notification_outbox(id) ON DELETE SET NULL,
  recipient_member_id UUID
    REFERENCES users(id) ON DELETE SET NULL,
  notification_type VARCHAR(40) NOT NULL
    CHECK (notification_type IN (
      'member_activation_otp',
      'member_login_otp',
      'loan_application_accepted',
      'loan_disbursed',
      'payment_due_reminder'
    )),
  status VARCHAR(16) NOT NULL
    CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'skipped')),
  template_name VARCHAR(120),
  template_parameters JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(template_parameters) = 'array'),
  provider_message_id VARCHAR(255),
  last_error_code VARCHAR(100),
  last_error_message VARCHAR(500),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ
);

CREATE INDEX idx_whatsapp_delivery_logs_created
  ON whatsapp_delivery_logs (created_at DESC);
CREATE INDEX idx_whatsapp_delivery_logs_status_created
  ON whatsapp_delivery_logs (status, created_at DESC);

INSERT INTO whatsapp_delivery_logs (
  outbox_id,
  recipient_member_id,
  notification_type,
  status,
  template_name,
  provider_message_id,
  last_error_code,
  attempt_count,
  created_at,
  updated_at,
  sent_at
)
SELECT id,
       recipient_member_id,
       notification_type,
       status,
       notification_type,
       provider_message_id,
       last_error_code,
       attempt_count,
       created_at,
       COALESCE(sent_at, created_at),
       sent_at
FROM whatsapp_notification_outbox;

-- Down Migration
DROP TABLE whatsapp_delivery_logs;
