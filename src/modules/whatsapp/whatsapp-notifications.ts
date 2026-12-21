import type { FastifyBaseLogger } from "fastify";
import type { PoolClient, QueryResultRow } from "pg";
import { pool } from "../../shared/database/pool";

export type WhatsAppNotificationType =
    | "loan_application_accepted"
    | "loan_disbursed"
    | "payment_due_reminder";
type WhatsAppTemplateType =
    | WhatsAppNotificationType
    | "member_account_activation_otp";

type WhatsAppConfig = {
    apiKey: string;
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
    notificationType: WhatsAppTemplateType,
    language: string,
    phone: string,
    parameters: string[],
): WhatsAppTemplatePayload {
    const components: WhatsAppTemplatePayload["components"] = [{
        type: "body",
        parameters: parameters.map((text) => ({ type: "text", text })),
    }];
    if (notificationType === "member_account_activation_otp") {
        const code = parameters[0];
        if (!code) {
            throw new Error("Member activation OTP template requires a code");
        }
        components.push({
            type: "button",
            sub_type: "url",
            index: "0",
            parameters: [{ type: "text", text: code }],
        });
    }

    return {
        to: phone,
        template_name: notificationType === "member_account_activation_otp"
            ? process.env.LEMINAI_MEMBER_OTP_TEMPLATE_NAME?.trim() ?? ""
            : templates[notificationType],
        language,
        components,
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
    data?: {
        id?: string;
        message_id?: string;
        wamid?: string;
        messages?: Array<{ id?: string }>;
    };
    messages?: Array<{ id?: string; message_status?: string }>;
    id?: string;
    message_id?: string;
    wamid?: string;
    status?: boolean;
    success?: boolean;
    message?: string | string[];
    error?: string | {
        code?: number | string;
        error_subcode?: number | string;
        is_transient?: boolean;
        message?: string;
        type?: string;
        error_data?: { details?: string };
    };
}

export interface WhatsAppTemplatePayload {
    to: string;
    template_name: string;
    language: string;
    components: Array<{
        type: "body" | "button";
        sub_type?: "url";
        index?: string;
        parameters: Array<{ type: "text"; text: string }>;
    }>;
}

class WhatsAppDeliveryError extends Error {
    constructor(
        message: string,
        readonly code: string,
        readonly retryable: boolean,
        readonly diagnostics?: Record<string, string | number>,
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
    const apiKey = process.env.LEMINAI_API_KEY?.trim();
    if (!apiKey) return null;
    return {
        apiKey,
        templateLanguage: process.env.WHATSAPP_TEMPLATE_LANGUAGE?.trim() || "en",
    };
}

export function buildLeminAiWhatsAppEndpoint(): string {
    return "https://app.leminai.com/api/v1/messages/template";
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
    notificationType: WhatsAppTemplateType,
    phone: string,
    parameters: string[],
): Promise<string> {
    const templateName = notificationType === "member_account_activation_otp"
        ? process.env.LEMINAI_MEMBER_OTP_TEMPLATE_NAME?.trim()
        : templates[notificationType];
    if (!templateName) {
        throw new WhatsAppDeliveryError(
            "LEMINAI_MEMBER_OTP_TEMPLATE_NAME must be set to an approved OTP template",
            "MISSING_OTP_TEMPLATE",
            false,
        );
    }

    const response = await fetch(
        buildLeminAiWhatsAppEndpoint(),
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${config.apiKey}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                ...buildWhatsAppTemplatePayload(
                    notificationType,
                    config.templateLanguage,
                    phone,
                    parameters,
                ),
                template_name: templateName,
            }),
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
        const apiError = typeof body?.error === "object" ? body.error : undefined;
        const apiCode = apiError?.code;
        const code = apiCode === undefined ? `HTTP_${response.status}` : `LEMINAI_${apiCode}`;
        const message = typeof body?.message === "string"
            ? body.message
            : Array.isArray(body?.message)
                ? body.message.join("; ")
                : undefined;
        throw new WhatsAppDeliveryError(
            apiError?.message ??
                (typeof body?.error === "string" ? body.error : undefined) ??
                message ??
                "LeminAi rejected the WhatsApp template message",
            code,
            response.status === 429 ||
            response.status >= 500 ||
            apiError?.is_transient === true,
            {
                httpStatus: response.status,
                ...(apiCode === undefined ? {} : { providerCode: String(apiCode) }),
                ...(apiError?.error_subcode === undefined
                    ? {}
                    : { providerSubcode: String(apiError.error_subcode) }),
                ...(apiError?.type ? { providerErrorType: apiError.type } : {}),
                ...(apiError?.error_data?.details
                    ? { providerDetails: apiError.error_data.details }
                    : {}),
            },
        );
    }

    if (body?.status === false || body?.success === false || body?.error) {
        const apiError = typeof body.error === "object" ? body.error : undefined;
        const message = typeof body.message === "string"
            ? body.message
            : Array.isArray(body.message)
                ? body.message.join("; ")
                : apiError?.message;
        throw new WhatsAppDeliveryError(
            message ?? (typeof body.error === "string" ? body.error : undefined) ??
                "LeminAi rejected the WhatsApp template message",
            apiError?.code === undefined
                ? "LEMINAI_REJECTED"
                : `LEMINAI_${apiError.code}`,
            apiError?.is_transient === true,
            apiError?.code === undefined
                ? {}
                : { providerCode: String(apiError.code) },
        );
    }

    const messageId = body?.data?.message_id ??
        body?.data?.wamid ??
        body?.data?.messages?.[0]?.id ??
        body?.data?.id ??
        body?.messages?.[0]?.id ??
        body?.message_id ??
        body?.wamid ??
        body?.id;
    if (!messageId) {
        throw new WhatsAppDeliveryError(
            "LeminAi response did not contain a WhatsApp message ID",
            "MISSING_MESSAGE_ID",
            true,
        );
    }
    return messageId;
}

export async function sendMemberActivationOtp(
    phone: string,
    code: string,
): Promise<void> {
    const config = getWhatsAppConfig();
    if (!config) {
        throw new Error("LEMINAI_API_KEY must be configured to deliver member activation OTPs");
    }
    await sendTemplate(
        config,
        "member_account_activation_otp",
        normalizeWhatsAppRecipient(phone),
        [code],
    );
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
     SET status = $2::varchar,
         locked_until = NULL,
         next_attempt_at = CASE WHEN $2::varchar = 'pending'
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
            logger.info(
                { notificationId: outbox.id, type: outbox.notification_type, reason: data.skipReason },
                "WhatsApp notification skipped",
            );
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
            "WhatsApp template accepted by LeminAi",
        );
    } catch (error) {
        const deliveryError = error instanceof WhatsAppDeliveryError
            ? error
            : new WhatsAppDeliveryError(
                "WhatsApp delivery failed",
                "NETWORK_ERROR",
                true,
            );
        logger.warn(
            {
                notificationId: outbox.id,
                type: outbox.notification_type,
                code: deliveryError.code,
                retryable: deliveryError.retryable,
                errorMessage: deliveryError.message,
                ...deliveryError.diagnostics,
            },
            "LeminAi WhatsApp template delivery failed",
        );
        try {
            await markFailedAttempt(outbox, error);
        } catch (updateError) {
            logger.error(
                { notificationId: outbox.id, err: updateError },
                "Failed to persist WhatsApp notification retry state",
            );
        }
    }
}

export function startWhatsAppNotificationWorker(
    logger: FastifyBaseLogger,
): () => void {
    if (process.env.WHATSAPP_NOTIFICATIONS_ENABLED?.trim().toLowerCase() !== "true") {
        logger.warn(
            "WhatsApp notifications are disabled; set WHATSAPP_NOTIFICATIONS_ENABLED=true after LeminAi is configured",
        );
        return () => { };
    }

    const config = getWhatsAppConfig();
    if (!config) {
        throw new Error(
            "WhatsApp notifications are enabled but LEMINAI_API_KEY is not configured",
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
            if (notifications.length > 0) {
                logger.info(
                    { count: notifications.length },
                    "WhatsApp notification batch claimed",
                );
            }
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
    logger.info(
        { intervalMs: workerIntervalMs, batchSize },
        "WhatsApp notification worker started",
    );
    void runCycle().catch((error: unknown) => {
        logger.error({ err: error }, "WhatsApp notification worker startup cycle failed");
    });

    return () => {
        stopped = true;
        clearInterval(timer);
    };
}
