-- Up Migration
ALTER TABLE email_notification_outbox
  DROP CONSTRAINT email_notification_outbox_notification_type_check,
  ADD CONSTRAINT email_notification_outbox_notification_type_check
    CHECK (notification_type IN (
      'loan_application_accepted', 'loan_disbursed', 'payment_due_reminder',
      'repayment_received'
    ));

-- Down Migration
-- Preserve history but keep older workers from claiming unsupported receipts.
UPDATE email_notification_outbox
SET status = 'failed', locked_until = NULL,
    last_error_code = 'NOTIFICATION_DISABLED',
    last_error_message = 'Repayment receipt migration rolled back'
WHERE notification_type = 'repayment_received'
  AND status IN ('pending', 'processing');

ALTER TABLE email_notification_outbox
  DROP CONSTRAINT email_notification_outbox_notification_type_check,
  ADD CONSTRAINT email_notification_outbox_notification_type_check
    CHECK (notification_type IN (
      'loan_application_accepted', 'loan_disbursed', 'payment_due_reminder'
    )) NOT VALID;
