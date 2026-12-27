import type { FastifyBaseLogger } from "fastify";
import type { PoolClient, QueryResultRow } from "pg";
import { Resend } from "resend";
import { pool } from "../../shared/database/pool";

export type EmailNotificationType =
    | "loan_application_accepted"
    | "loan_disbursed"
    | "repayment_received"
    | "payment_due_reminder";

interface OutboxRow extends QueryResultRow {
    id: string;
    recipient_user_id: string;
    notification_type: EmailNotificationType;
    reference_id: string;
    attempt_count: number;
}

interface EmailData extends QueryResultRow {
    email: string | null;
    name: string;
    application_number?: string;
    account_number?: string;
    amount?: string | number;
    repayment_id?: string;
    paid_at?: Date;
    payment_method?: string;
    due_date?: Date | string;
    remaining_due?: string | number;
}

interface EmailConfig {
    from: string;
    client: Resend;
}

interface EmailMessage {
    subject: string;
    text: string;
    html: string;
}

const maxAttempts = 8;
const batchSize = 10;
const workerIntervalMs = 60_000;
const notificationTimeZone = "Asia/Kolkata";

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (character) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "\"": "&quot;",
        "'": "&#39;",
    })[character]!);
}

function formatAmount(value: string | number | undefined): string {
    const amount = Number(value);
    return Number.isFinite(amount)
        ? new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(amount)
        : "the scheduled amount";
}

function formatDate(value: Date | string | undefined): string {
    if (!value) return "the scheduled date";
    const date = value instanceof Date ? value : new Date(`${value}T00:00:00`);
    return Number.isNaN(date.getTime())
        ? "the scheduled date"
        : new Intl.DateTimeFormat("en-IN", {
            day: "numeric",
            month: "long",
            year: "numeric",
            timeZone: notificationTimeZone,
        }).format(date);
}

function buildEmailMessage(
    type: EmailNotificationType,
    data: EmailData,
): EmailMessage {
    const name = data.name.trim() || "Member";
    const details: string[] = [];
    let subject: string;

    switch (type) {
        case "loan_application_accepted":
            subject = `Loan application ${data.application_number ?? ""} accepted`;
            details.push(
                `Your loan application ${data.application_number ?? ""} has been accepted.`,
                "Please contact your branch for the next steps.",
            );
            break;
        case "loan_disbursed":
            subject = `Loan ${data.account_number ?? ""} disbursed`;
            details.push(
                `Your loan account ${data.account_number ?? ""} has been disbursed.`,
                `Loan amount: ${formatAmount(data.amount)}.`,
            );
            break;
        case "repayment_received": {
            if (!data.repayment_id || !data.account_number || !data.paid_at ||
                !data.payment_method || !Number.isFinite(Number(data.amount))) {
                throw new Error("Incomplete repayment receipt");
            }
            const paidAt = new Intl.DateTimeFormat("en-IN", {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: notificationTimeZone,
            }).format(data.paid_at);
            subject = "Payment received | AM Door To Door Micro Foundation";
            details.push(
                "Thank you. We have recorded your loan repayment.",
                `Amount received: ${formatAmount(data.amount)}`,
                `Loan account: ${data.account_number}`,
                `Payment date: ${paidAt} IST`,
                `Payment method: ${data.payment_method}`,
                `Receipt ID: ${data.repayment_id}`,
                "Please keep this receipt for your records. If any details are incorrect, contact your branch.",
            );
            break;
        }
        case "payment_due_reminder":
            subject = `Installment due ${formatDate(data.due_date)}`;
            details.push(
                `Your loan account ${data.account_number ?? ""} has an installment due on ${formatDate(data.due_date)}.`,
                `Amount remaining: ${formatAmount(data.remaining_due)}.`,
            );
            break;
    }

    const signature = type === "repayment_received"
        ? "AM Door To Door Micro Foundation"
        : "Door To Door Micro Finance";
    const text = [`Hello ${name},`, "", ...details, "", "Regards,", signature].join("\n");
    const html = `<p>Hello ${escapeHtml(name)},</p>${details
        .map((detail) => `<p>${escapeHtml(detail)}</p>`)
        .join("")}<p>Regards,<br>${signature}</p>`;
    return { subject, text, html };
}

function getEmailConfig(logger: FastifyBaseLogger): EmailConfig | null {
    const apiKey = process.env.RESEND_API_KEY?.trim();
    const from = process.env.RESEND_FROM?.trim();
    if (!apiKey && !from) {
        logger.warn("Email notifications are waiting for RESEND_API_KEY and RESEND_FROM configuration");
        return null;
    }
    if (!apiKey || !from) {
        throw new Error("RESEND_API_KEY and RESEND_FROM are both required for email notifications");
    }

    return {
        from,
        client: new Resend(apiKey),
    };
}

async function enqueueEmail(
    client: PoolClient,
    recipientUserId: string,
    notificationType: EmailNotificationType,
    referenceId: string,
    eventKey: string,
): Promise<void> {
    await client.query(
        `INSERT INTO email_notification_outbox
         (recipient_user_id, notification_type, reference_id, event_key)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (notification_type, event_key) DO NOTHING`,
        [recipientUserId, notificationType, referenceId, eventKey],
    );
}

export function enqueueLoanApplicationAccepted(
    client: PoolClient,
    memberId: string,
    applicationId: string,
    applicationNumber: string,
): Promise<void> {
    return enqueueEmail(
        client,
        memberId,
        "loan_application_accepted",
        applicationId,
        `application:${applicationNumber}`,
    );
}

export function enqueueLoanDisbursed(
    client: PoolClient,
    memberId: string,
    accountId: string,
): Promise<void> {
    return enqueueEmail(client, memberId, "loan_disbursed", accountId, `account:${accountId}`);
}

// Use the posted repayment as the source of both the receipt and its recipient.
export async function enqueueRepaymentReceived(
    client: PoolClient,
    repaymentId: string,
): Promise<void> {
    await client.query(
        `INSERT INTO email_notification_outbox
         (recipient_user_id, notification_type, reference_id, event_key)
         SELECT application.member_id, 'repayment_received', repayment.id,
                'repayment:' || repayment.id::text
         FROM personal_loan_repayments repayment
         JOIN personal_loan_accounts account ON account.id = repayment.account_id
         JOIN personal_loan_applications application ON application.id = account.application_id
         WHERE repayment.id = $1
         ON CONFLICT (notification_type, event_key) DO NOTHING`,
        [repaymentId],
    );
}

async function enqueueDueRepaymentReminders(): Promise<void> {
    await pool.query(
        `INSERT INTO email_notification_outbox
         (recipient_user_id, notification_type, reference_id, event_key)
         SELECT application.member_id,
                'payment_due_reminder',
                installment.id,
                'installment:' || installment.id::text
         FROM personal_loan_installments installment
         JOIN personal_loan_accounts account ON account.id = installment.account_id
         JOIN personal_loan_applications application
           ON application.id = account.application_id
         WHERE installment.due_date =
                 (NOW() AT TIME ZONE $1)::date + 3
           AND installment.paid_amount < installment.amount
           AND (NOW() AT TIME ZONE $1)::time >= TIME '09:00'
         ON CONFLICT (notification_type, event_key) DO NOTHING`,
        [notificationTimeZone],
    );
}

function getEmailDataQuery(type: EmailNotificationType): string {
    if (type === "loan_application_accepted") {
        return `SELECT personal.contact_email AS email,
                       application.applicant_name AS name,
                       application.application_number
                FROM email_notification_outbox outbox
                JOIN personal_loan_applications application
                  ON application.id = outbox.reference_id
                 AND application.member_id = outbox.recipient_user_id
                LEFT JOIN member_personal_information personal
                  ON personal.user_id = outbox.recipient_user_id
                WHERE outbox.id = $1`;
    }
    if (type === "repayment_received") {
        return `SELECT personal.contact_email AS email,
                       application.applicant_name AS name,
                       account.account_number,
                       repayment.id AS repayment_id,
                       repayment.amount,
                       repayment.created_at AS paid_at,
                       repayment.payment_method
                FROM email_notification_outbox outbox
                JOIN personal_loan_repayments repayment ON repayment.id = outbox.reference_id
                JOIN personal_loan_accounts account ON account.id = repayment.account_id
                JOIN personal_loan_applications application
                  ON application.id = account.application_id
                 AND application.member_id = outbox.recipient_user_id
                LEFT JOIN member_personal_information personal
                  ON personal.user_id = outbox.recipient_user_id
                WHERE outbox.id = $1`;
    }
    if (type === "loan_disbursed") {
        return `SELECT personal.contact_email AS email,
                       application.applicant_name AS name,
                       account.account_number,
                       account.amount
                FROM email_notification_outbox outbox
                JOIN personal_loan_accounts account ON account.id = outbox.reference_id
                JOIN personal_loan_applications application
                  ON application.id = account.application_id
                 AND application.member_id = outbox.recipient_user_id
                LEFT JOIN member_personal_information personal
                  ON personal.user_id = outbox.recipient_user_id
                WHERE outbox.id = $1`;
    }
    return `SELECT personal.contact_email AS email,
                   application.applicant_name AS name,
                   account.account_number,
                   installment.due_date,
                   installment.amount - installment.paid_amount AS remaining_due
            FROM email_notification_outbox outbox
            JOIN personal_loan_installments installment ON installment.id = outbox.reference_id
            JOIN personal_loan_accounts account ON account.id = installment.account_id
            JOIN personal_loan_applications application
              ON application.id = account.application_id
             AND application.member_id = outbox.recipient_user_id
            LEFT JOIN member_personal_information personal
              ON personal.user_id = outbox.recipient_user_id
            WHERE outbox.id = $1`;
}

async function withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

async function claimNotifications(): Promise<OutboxRow[]> {
    return withTransaction(async (client) => {
        await client.query(
            `UPDATE email_notification_outbox
             SET status = 'failed',
                 locked_until = NULL,
                 last_error_code = 'NOTIFICATION_DISABLED',
                 last_error_message = 'Member welcome emails are disabled'
             WHERE notification_type = 'member_welcome'
               AND status IN ('pending', 'processing')`,
        );
        const result = await client.query<OutboxRow>(
            `WITH eligible AS (
               SELECT id
               FROM email_notification_outbox
               WHERE attempt_count < $1
                 AND (
                   (status = 'pending' AND next_attempt_at <= NOW()) OR
                   (status = 'processing' AND locked_until < NOW())
                 )
               ORDER BY next_attempt_at, created_at
               FOR UPDATE SKIP LOCKED
               LIMIT $2
             )
             UPDATE email_notification_outbox outbox
             SET status = 'processing',
                 attempt_count = outbox.attempt_count + 1,
                 locked_until = NOW() + INTERVAL '5 minutes'
             FROM eligible
             WHERE outbox.id = eligible.id
             RETURNING outbox.id, outbox.recipient_user_id,
                       outbox.notification_type, outbox.reference_id,
                       outbox.attempt_count`,
            [maxAttempts, batchSize],
        );
        return result.rows;
    });
}

async function loadEmailData(outbox: OutboxRow): Promise<EmailData> {
    const result = await pool.query<EmailData>(
        getEmailDataQuery(outbox.notification_type),
        [outbox.id],
    );
    const data = result.rows[0];
    if (!data) throw new Error("Email notification source record is no longer available");
    if (!data.email?.trim()) {
        throw new Error("Member email address is missing");
    }
    return data;
}

async function updateOutbox(
    outbox: OutboxRow,
    status: "sent" | "pending" | "failed",
    error: unknown = null,
): Promise<void> {
    const retryDelaySeconds = Math.min(
        21_600,
        30 * 2 ** Math.max(0, outbox.attempt_count - 1),
    );
    const errorCode = error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code.slice(0, 100)
        : error ? "RESEND_DELIVERY_FAILED" : null;
    const message = error instanceof Error
        ? error.message.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email redacted]").slice(0, 500)
        : null;
    const result = await pool.query(
        `UPDATE email_notification_outbox
         SET status = $2::varchar,
             locked_until = NULL,
             next_attempt_at = CASE WHEN $2::varchar = 'pending'
               THEN NOW() + ($3 * INTERVAL '1 second')
               ELSE next_attempt_at END,
             last_error_code = $4,
             last_error_message = $5,
             sent_at = CASE WHEN $2::varchar = 'sent' THEN NOW() ELSE sent_at END
         WHERE id = $1 AND status = 'processing'`,
        [outbox.id, status, retryDelaySeconds, errorCode, message],
    );
    if (result.rowCount !== 1) throw new Error("Email notification queue state was not updated");
}

async function processNotification(
    config: EmailConfig,
    outbox: OutboxRow,
    logger: FastifyBaseLogger,
): Promise<void> {
    try {
        const data = await loadEmailData(outbox);
        const message = buildEmailMessage(outbox.notification_type, data);
        const result = await config.client.emails.send({
            from: config.from,
            to: data.email!.trim(),
            ...message,
        }, outbox.notification_type === "repayment_received"
            ? { idempotencyKey: `repayment/${outbox.reference_id}` }
            : undefined);
        if (result.error) {
            throw Object.assign(new Error(result.error.message), {
                code: result.error.name,
            });
        }
        await updateOutbox(outbox, "sent");
        logger.info(
            {
                notificationId: outbox.id,
                type: outbox.notification_type,
                providerEmailId: result.data.id,
            },
            "Email notification accepted by Resend",
        );
    } catch (error) {
        const permanentlyFailed = outbox.attempt_count >= maxAttempts ||
            (error instanceof Error && error.message === "Member email address is missing");
        await updateOutbox(outbox, permanentlyFailed ? "failed" : "pending", error);
        logger.error(
            { err: error, notificationId: outbox.id, type: outbox.notification_type },
            "Email notification delivery failed",
        );
    }
}

export function startEmailNotificationWorker(logger: FastifyBaseLogger): () => void {
    const config = getEmailConfig(logger);
    if (!config) return () => {};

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
                    "Email notification batch claimed",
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
    const runCycleSafely = () => {
        void runCycle().catch((error: unknown) => {
            logger.error({ err: error }, "Email notification worker cycle failed");
        });
    };

    runCycleSafely();
    const timer = setInterval(runCycleSafely, workerIntervalMs);
    timer.unref();
    logger.info(
        { intervalMs: workerIntervalMs, batchSize },
        "Email notification worker started",
    );
    return () => {
        stopped = true;
        clearInterval(timer);
    };
}
