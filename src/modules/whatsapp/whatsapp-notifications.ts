import type { FastifyBaseLogger } from "fastify";
import type { PoolClient, QueryResultRow } from "pg";
import { pool } from "../../shared/database/pool";

export type WhatsAppNotificationType =
  | "loan_application_accepted"
  | "loan_disbursed"
  | "payment_due_reminder";

type WhatsAppConfig = {
  accessToken: string;
  apiVersion: string;
  businessAccountId: string;
  phoneNumberId: string;
  templateLanguage: string;
};

interface OutboxRow extends QueryResultRow {
  id: string;
  recipient_member_id: string;
  notification_type: WhatsAppNotificationType;
  reference_id: string;
  attempt_count: number;
}

export function buildWhatsAppTemplatePayload(
  notificationType: WhatsAppNotificationType,
  language: string,
  phone: string,
  parameters: string[],
): WhatsAppTemplatePayload {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: phone,
    type: "template",
    template: {
      name: templates[notificationType],
      language: { code: language },
      components: [{
        type: "body",
        parameters: parameters.map((text) => ({ type: "text", text })),
      }],
    },
  };
}

interface RecipientRow extends QueryResultRow {
  mobile_number: string | null;
  communication_whatsapp_consent: boolean;
}

interface MessageDataRow extends RecipientRow {
  applicant_name: string;
  application_number: string;
  account_number?: string;
  amount?: string | number;
  loan_date?: string | Date;
  first_due_date?: string | Date;
  first_due_amount?: string | number;
  due_date?: string | Date;
  remaining_due?: string | number;
}

interface WhatsAppApiResult {
  messages?: Array<{ id?: string }>;
  error?: {
    code?: number;
    error_subcode?: number;
    is_transient?: boolean;
  };
}

export interface WhatsAppTemplatePayload {
  messaging_product: "whatsapp";
  recipient_type: "individual";
  to: string;
  type: "template";
  template: {
    name: string;
    language: { code: string };
    components: Array<{
      type: "body";
      parameters: Array<{ type: "text"; text: string }>;
    }>;
  };
}

class WhatsAppDeliveryError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "WhatsAppDeliveryError";
  }
}

const templates: Record<WhatsAppNotificationType, string> = {
  loan_application_accepted: "loan_application_accepted",
  loan_disbursed: "loan_disbursed",
  payment_due_reminder: "payment_due_reminder",
};

const maxAttempts = 8;
const batchSize = 10;
const workerIntervalMs = 60_000;
const reminderTimeZone = "Asia/Kolkata";

function getWhatsAppConfig(): WhatsAppConfig | null {
  const required = {
    WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID?.trim(),
    WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN?.trim(),
    WHATSAPP_BUSINESS_ACCOUNT_ID: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim(),
    WHATSAPP_API_VERSION: process.env.WHATSAPP_API_VERSION?.trim(),
  };
  const missing = Object.entries(required)
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (missing.length === Object.keys(required).length) return null;
  if (missing.length) {
    throw new Error(`WhatsApp configuration is incomplete: ${missing.join(", ")}`);
  }

  const phoneNumberId = required.WHATSAPP_PHONE_NUMBER_ID;
  const accessToken = required.WHATSAPP_ACCESS_TOKEN;
  const businessAccountId = required.WHATSAPP_BUSINESS_ACCOUNT_ID;
  const version = required.WHATSAPP_API_VERSION;
  if (!phoneNumberId || !accessToken || !businessAccountId || !version) {
    throw new Error("WhatsApp configuration validation failed");
  }
  if (!/^v?\d+\.\d+$/i.test(version)) {
    throw new Error("WHATSAPP_API_VERSION must be a version such as v23.0");
  }
  if (!/^\d+$/.test(phoneNumberId)) {
    throw new Error("WHATSAPP_PHONE_NUMBER_ID must contain only digits");
  }
  if (!/^\d+$/.test(businessAccountId)) {
    throw new Error("WHATSAPP_BUSINESS_ACCOUNT_ID must contain only digits");
  }

  return {
    phoneNumberId,
    accessToken,
    businessAccountId,
    apiVersion: version.toLowerCase().startsWith("v") ? version : `v${version}`,
    templateLanguage: process.env.WHATSAPP_TEMPLATE_LANGUAGE?.trim() || "en_US",
  };
}

export function normalizeWhatsAppRecipient(phone: string): string {
  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length === 10) digits = `91${digits}`;
  else if (digits.length === 11 && digits.startsWith("0")) digits = `91${digits.slice(1)}`;

  if (digits.length < 8 || digits.length > 15) {
    throw new WhatsAppDeliveryError(
      "Member phone number is not valid for WhatsApp",
      "INVALID_RECIPIENT",
      false,
    );
  }
  return digits;
}

function formatAmount(value: string | number): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) {
    throw new WhatsAppDeliveryError("Loan amount is invalid", "INVALID_MESSAGE_DATA", false);
  }
  return new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: 2,
  }).format(amount);
}

function formatDate(value: string | Date): string {
  const date = value instanceof Date
    ? value
    : new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    throw new WhatsAppDeliveryError("Loan date is invalid", "INVALID_MESSAGE_DATA", false);
  }
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function parametersFor(
  notificationType: WhatsAppNotificationType,
  row: MessageDataRow,
): string[] {
  switch (notificationType) {
    case "loan_application_accepted":
      return [row.applicant_name, row.application_number];
    case "loan_disbursed":
      if (
        row.account_number === undefined ||
        row.amount === undefined ||
        row.loan_date === undefined ||
        row.first_due_date === undefined ||
        row.first_due_amount === undefined
      ) {
        throw new WhatsAppDeliveryError(
          "Disbursement message data is incomplete",
          "INVALID_MESSAGE_DATA",
          false,
        );
      }
      return [
        row.applicant_name,
        row.account_number,
        formatAmount(row.amount),
        formatDate(row.loan_date),
        formatAmount(row.first_due_amount),
        formatDate(row.first_due_date),
      ];
    case "payment_due_reminder":
      if (row.account_number === undefined || row.remaining_due === undefined || row.due_date === undefined) {
        throw new WhatsAppDeliveryError(
          "Repayment reminder data is incomplete",
          "INVALID_MESSAGE_DATA",
          false,
        );
      }
      return [
        row.applicant_name,
        row.account_number,
        formatAmount(row.remaining_due),
        formatDate(row.due_date),
      ];
  }
}

function getMessageDataQuery(type: WhatsAppNotificationType): string {
  const commonColumns = `
    pa.applicant_name,
    pa.application_number,
    personal.mobile_number,
    COALESCE(consent.communication_whatsapp_consent, FALSE)
      AS communication_whatsapp_consent`;
  if (type === "loan_application_accepted") {
    return `SELECT ${commonColumns}
      FROM whatsapp_notification_outbox outbox
      JOIN personal_loan_applications pa
        ON pa.id = outbox.reference_id
       AND pa.member_id = outbox.recipient_member_id
      LEFT JOIN member_personal_information personal
        ON personal.user_id = outbox.recipient_member_id
      LEFT JOIN member_verification_consents consent
        ON consent.user_id = outbox.recipient_member_id
      WHERE outbox.id = $1`;
  }

  if (type === "loan_disbursed") {
    return `SELECT ${commonColumns},
        account.account_number,
        account.amount,
        account.loan_date,
        first_installment.due_date AS first_due_date,
        first_installment.amount AS first_due_amount
      FROM whatsapp_notification_outbox outbox
      JOIN personal_loan_accounts account
        ON account.id = outbox.reference_id
      JOIN personal_loan_applications pa
        ON pa.id = account.application_id
       AND pa.member_id = outbox.recipient_member_id
      LEFT JOIN personal_loan_installments first_installment
        ON first_installment.account_id = account.id
       AND first_installment.installment_number = 1
      LEFT JOIN member_personal_information personal
        ON personal.user_id = outbox.recipient_member_id
      LEFT JOIN member_verification_consents consent
        ON consent.user_id = outbox.recipient_member_id
      WHERE outbox.id = $1`;
  }

  return `SELECT ${commonColumns},
      account.account_number,
      installment.due_date,
      installment.amount - installment.paid_amount AS remaining_due
    FROM whatsapp_notification_outbox outbox
    JOIN personal_loan_installments installment
      ON installment.id = outbox.reference_id
    JOIN personal_loan_accounts account
      ON account.id = installment.account_id
    JOIN personal_loan_applications pa
      ON pa.id = account.application_id
     AND pa.member_id = outbox.recipient_member_id
    LEFT JOIN member_personal_information personal
      ON personal.user_id = outbox.recipient_member_id
    LEFT JOIN member_verification_consents consent
      ON consent.user_id = outbox.recipient_member_id
    WHERE outbox.id = $1`;
}

async function enqueueWhatsAppNotification(
  client: PoolClient,
  notificationType: WhatsAppNotificationType,
  memberId: string,
  referenceId: string,
  eventKey: string,
): Promise<void> {
  if (process.env.WHATSAPP_NOTIFICATIONS_ENABLED?.trim().toLowerCase() !== "true") {
    return;
  }
  await client.query(
    `INSERT INTO whatsapp_notification_outbox
       (recipient_member_id, notification_type, reference_id, event_key)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (notification_type, event_key) DO NOTHING`,
    [memberId, notificationType, referenceId, eventKey],
  );
}

export async function enqueueLoanApplicationAccepted(
  client: PoolClient,
  memberId: string,
  applicationId: string,
  applicationNumber: string,
): Promise<void> {
  await enqueueWhatsAppNotification(
    client,
    "loan_application_accepted",
    memberId,
    applicationId,
    `application:${applicationNumber}`,
  );
}

export async function enqueueLoanDisbursed(
  client: PoolClient,
  memberId: string,
  accountId: string,
): Promise<void> {
  await enqueueWhatsAppNotification(
    client,
    "loan_disbursed",
    memberId,
    accountId,
    `account:${accountId}`,
  );
}

async function enqueueDueRepaymentReminders(): Promise<void> {
  if (process.env.WHATSAPP_NOTIFICATIONS_ENABLED?.trim().toLowerCase() !== "true") {
    return;
  }
  await pool.query(
    `INSERT INTO whatsapp_notification_outbox
       (recipient_member_id, notification_type, reference_id, event_key)
     SELECT application.member_id,
            'payment_due_reminder',
            installment.id,
            'installment:' || installment.id::text
     FROM personal_loan_installments installment
     JOIN personal_loan_accounts account
       ON account.id = installment.account_id
     JOIN personal_loan_applications application
       ON application.id = account.application_id
     JOIN member_verification_consents consent
       ON consent.user_id = application.member_id
      AND consent.communication_whatsapp_consent IS TRUE
     WHERE installment.due_date =
             (NOW() AT TIME ZONE $1)::date + 3
       AND installment.paid_amount < installment.amount
       AND (NOW() AT TIME ZONE $1)::time >= TIME '09:00'
     ON CONFLICT (notification_type, event_key) DO NOTHING`,
    [reminderTimeZone],
  );
}

async function claimNotifications(): Promise<OutboxRow[]> {
  await pool.query(
    `UPDATE whatsapp_notification_outbox
     SET status = 'failed',
         locked_until = NULL,
         last_error_code = 'MAX_ATTEMPTS_EXCEEDED'
     WHERE status = 'processing'
       AND locked_until < NOW()
       AND attempt_count >= $1`,
    [maxAttempts],
  );

  const result = await pool.query<OutboxRow>(
    `WITH eligible AS (
       SELECT id
       FROM whatsapp_notification_outbox
       WHERE attempt_count < $1
         AND (
           (status = 'pending' AND next_attempt_at <= NOW()) OR
           (status = 'processing' AND locked_until < NOW())
         )
       ORDER BY next_attempt_at, created_at
       FOR UPDATE SKIP LOCKED
       LIMIT $2
     )
     UPDATE whatsapp_notification_outbox outbox
     SET status = 'processing',
         attempt_count = outbox.attempt_count + 1,
         locked_until = NOW() + INTERVAL '5 minutes'
     FROM eligible
     WHERE outbox.id = eligible.id
     RETURNING outbox.id, outbox.recipient_member_id,
               outbox.notification_type, outbox.reference_id,
               outbox.attempt_count`,
    [maxAttempts, batchSize],
  );
  return result.rows;
}

async function loadNotificationData(
  outbox: OutboxRow,
): Promise<
  | { phone: string; parameters: string[] }
  | { skipReason: "CONSENT_WITHDRAWN" | "REPAYMENT_ALREADY_PAID" }
> {
  const result = await pool.query<MessageDataRow>(
    getMessageDataQuery(outbox.notification_type),
    [outbox.id],
  );
  const row = result.rows[0];
  if (!row) {
    throw new WhatsAppDeliveryError(
      "Notification source record is no longer available or has already been paid",
      "SOURCE_NOT_AVAILABLE",
      false,
    );
  }
  if (!row.communication_whatsapp_consent) {
    return { skipReason: "CONSENT_WITHDRAWN" };
  }
  if (
    outbox.notification_type === "payment_due_reminder" &&
    Number(row.remaining_due) <= 0
  ) {
    return { skipReason: "REPAYMENT_ALREADY_PAID" };
  }
  if (!row.mobile_number?.trim()) {
    throw new WhatsAppDeliveryError(
      "Member has no WhatsApp phone number",
      "MISSING_RECIPIENT",
      false,
    );
  }
  return {
    phone: normalizeWhatsAppRecipient(row.mobile_number),
    parameters: parametersFor(outbox.notification_type, row),
  };
}

async function sendTemplate(
  config: WhatsAppConfig,
  notificationType: WhatsAppNotificationType,
  phone: string,
  parameters: string[],
): Promise<string> {
  const response = await fetch(
    `https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildWhatsAppTemplatePayload(
        notificationType,
        config.templateLanguage,
        phone,
        parameters,
      )),
      signal: AbortSignal.timeout(15_000),
    },
  );

  let body: WhatsAppApiResult | null = null;
  try {
    body = await response.json() as WhatsAppApiResult;
  } catch {
    if (response.ok) {
      throw new WhatsAppDeliveryError(
        "WhatsApp API returned an unreadable response",
        "INVALID_API_RESPONSE",
        true,
      );
    }
  }

  if (!response.ok) {
    const apiCode = body?.error?.code;
    const code = apiCode === undefined ? `HTTP_${response.status}` : `META_${apiCode}`;
    throw new WhatsAppDeliveryError(
      "WhatsApp API rejected the template message",
      code,
      response.status === 429 ||
        response.status >= 500 ||
        body?.error?.is_transient === true,
    );
  }

  const messageId = body?.messages?.[0]?.id;
  if (!messageId) {
    throw new WhatsAppDeliveryError(
      "WhatsApp API response did not contain a message ID",
      "MISSING_MESSAGE_ID",
      true,
    );
  }
  return messageId;
}

async function markSkipped(
  id: string,
  reason: "CONSENT_WITHDRAWN" | "REPAYMENT_ALREADY_PAID",
): Promise<void> {
  await pool.query(
    `UPDATE whatsapp_notification_outbox
     SET status = 'skipped', locked_until = NULL, last_error_code = $2
     WHERE id = $1 AND status = 'processing'`,
    [id, reason],
  );
}

async function markSent(id: string, messageId: string): Promise<void> {
  await pool.query(
    `UPDATE whatsapp_notification_outbox
     SET status = 'sent', locked_until = NULL, sent_at = NOW(),
         provider_message_id = $2, last_error_code = NULL
     WHERE id = $1 AND status = 'processing'`,
    [id, messageId],
  );
}

async function markFailedAttempt(
  outbox: OutboxRow,
  error: unknown,
): Promise<void> {
  const deliveryError = error instanceof WhatsAppDeliveryError
    ? error
    : new WhatsAppDeliveryError("WhatsApp delivery failed", "NETWORK_ERROR", true);
  const permanentlyFailed =
    !deliveryError.retryable || outbox.attempt_count >= maxAttempts;
  const retryDelaySeconds = Math.min(
    21_600,
    30 * 2 ** Math.max(0, outbox.attempt_count - 1),
  );
  await pool.query(
    `UPDATE whatsapp_notification_outbox
     SET status = $2,
         locked_until = NULL,
         next_attempt_at = CASE WHEN $2 = 'pending'
           THEN NOW() + ($3 * INTERVAL '1 second')
           ELSE next_attempt_at END,
         last_error_code = $4
     WHERE id = $1 AND status = 'processing'`,
    [
      outbox.id,
      permanentlyFailed ? "failed" : "pending",
      retryDelaySeconds,
      deliveryError.code,
    ],
  );
}

async function processNotification(
  config: WhatsAppConfig,
  outbox: OutboxRow,
  logger: FastifyBaseLogger,
): Promise<void> {
  try {
    const data = await loadNotificationData(outbox);
    if ("skipReason" in data) {
      await markSkipped(outbox.id, data.skipReason);
      return;
    }
    const messageId = await sendTemplate(
      config,
      outbox.notification_type,
      data.phone,
      data.parameters,
    );
    await markSent(outbox.id, messageId);
    logger.info(
      { notificationId: outbox.id, type: outbox.notification_type },
      "WhatsApp template accepted by Meta",
    );
  } catch (error) {
    await markFailedAttempt(outbox, error);
    const code = error instanceof WhatsAppDeliveryError ? error.code : "NETWORK_ERROR";
    logger.warn(
      { notificationId: outbox.id, type: outbox.notification_type, code },
      "WhatsApp template delivery failed",
    );
  }
}

export function startWhatsAppNotificationWorker(
  logger: FastifyBaseLogger,
): () => void {
  if (process.env.WHATSAPP_NOTIFICATIONS_ENABLED?.trim().toLowerCase() !== "true") {
    logger.warn(
      "WhatsApp notifications are disabled; set WHATSAPP_NOTIFICATIONS_ENABLED=true after templates are approved",
    );
    return () => {};
  }

  const config = getWhatsAppConfig();
  if (!config) {
    throw new Error(
      "WhatsApp notifications are enabled but no WhatsApp credentials are configured",
    );
  }

  let stopped = false;
  let running = false;

  const runCycle = async () => {
    if (stopped || running) return;
    running = true;
    try {
      await enqueueDueRepaymentReminders();
      const notifications = await claimNotifications();
      for (const notification of notifications) {
        if (stopped) break;
        await processNotification(config, notification, logger);
      }
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    void runCycle().catch((error: unknown) => {
      logger.error({ err: error }, "WhatsApp notification worker cycle failed");
    });
  }, workerIntervalMs);
  timer.unref();
  void runCycle().catch((error: unknown) => {
    logger.error({ err: error }, "WhatsApp notification worker startup cycle failed");
  });

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
