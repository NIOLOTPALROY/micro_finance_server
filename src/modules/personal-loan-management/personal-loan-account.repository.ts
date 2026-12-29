import type { PoolClient, QueryResultRow } from "pg";
import { pool } from "../../shared/database/pool";
import { decryptApplication } from "./personal-loan-application.repository";
import type { ApplicationRow } from "./personal-loan-application.repository";
import type {
  PersonalLoanAccountDetail,
  PersonalLoanAccountSummary,
  PersonalLoanOverdueAccount,
  PersonalLoanPaymentMethod,
  PersonalLoanRepaymentBody,
} from "./personal-loan-account.types";
import type {
  PersonalLoanApplicationActivity,
  PersonalLoanDisbursementBody,
} from "./personal-loan-application.types";
import { enqueueLoanDisbursed, enqueueRepaymentReceived } from "../email/email-notifications";

interface AccountRow extends QueryResultRow {
  id: string;
  account_number: string;
  application_record_id: string;
  collector_id: string | null;
  officer_name: string | null;
  application_number: string;
  member_id: string;
  member_number: string;
  applicant_name: string;
  mobile_number: string;
  branch_name: string;
  loan_date: string;
  amount: string | number;
  interest: string | number;
  payable: string | number;
  payment: string | number;
  due: string | number;
  total?: string | number;
  application_data_nonce: Buffer;
  application_data_ciphertext: Buffer;
  application_data_auth_tag: Buffer;
  overdue_amount?: string | number;
  days_past_due?: number;
  next_due_date?: string;
}

interface InstallmentRow extends QueryResultRow {
  installment_number: number;
  due_date: string;
  amount: string | number;
  paid_amount: string | number;
  status: "Pending" | "Partial" | "Paid";
}

interface TransactionRow extends QueryResultRow {
  id: string;
  created_at: Date;
  amount: string | number;
  payment_method: PersonalLoanPaymentMethod;
  reference: string | null;
  received_by_name: string;
}

export type PersonalLoanCollectionStatus = "all" | "unpaid" | "overdue" | "paid";

export interface PersonalLoanCollectionQuery {
  fromDate?: string;
  toDate?: string;
  search?: string;
  status: PersonalLoanCollectionStatus;
  page: number;
  limit: number;
}

interface CollectionRow extends QueryResultRow {
  id: string;
  account_id: string;
  account_number: string;
  member_record_id: string;
  member_number: string;
  customer_name: string;
  mobile_number: string;
  branch_name: string;
  product: string;
  installment_number: number;
  due_date: string;
  amount: string | number;
  paid_amount: string | number;
  outstanding: string | number;
  status: "Pending" | "Partial" | "Paid";
  days_past_due: number;
}

interface CollectionPaymentRow extends QueryResultRow {
  id: string;
  account_number: string;
  member_number: string;
  customer_name: string;
  branch_name: string;
  created_at: Date;
  amount: string | number;
  payment_method: PersonalLoanPaymentMethod;
  reference: string | null;
  received_by_name: string;
}

interface DisbursementApplicationRow extends QueryResultRow, ApplicationRow {
  id: string;
}

export class PersonalLoanAccountError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "PersonalLoanAccountError";
  }
}

function money(value: string | number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function cents(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new PersonalLoanAccountError("Repayment amount must be greater than zero", 400);
  }
  const rounded = Math.round(value * 100);
  if (!Number.isSafeInteger(rounded) || Math.abs(value - rounded / 100) > 1e-8) {
    throw new PersonalLoanAccountError("Repayment amount must be a valid amount to the nearest cent", 400);
  }
  return rounded;
}

function dateOnly(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
}

// Account aliases are shared by the mobile list, details and locked payment insert.
export const assignedToAgent = (parameter: string) =>
  `(${parameter}::uuid = pa.assigned_employee_id OR ${parameter}::uuid = pla.collector_id)`;

const accountSelect = `
  SELECT pla.id, pla.account_number, pla.application_id AS application_record_id,
         pla.collector_id, CASE WHEN pa.assigned_employee_id IS NOT NULL THEN pa.assigned_employee END AS officer_name,
         pa.application_number, pa.member_id, pa.member_number,
         pa.applicant_name, pa.mobile_number, pa.branch_name, pla.loan_date,
         pla.amount, pla.interest, pla.payable,
         COALESCE((SELECT SUM(pr.amount) FROM personal_loan_repayments pr
                   WHERE pr.account_id = pla.id), 0) AS payment,
         COALESCE((SELECT SUM(pi.amount - pi.paid_amount)
                   FROM personal_loan_installments pi
                   WHERE pi.account_id = pla.id), 0) AS due,
         COALESCE((SELECT SUM(pi.amount - pi.paid_amount)
                   FROM personal_loan_installments pi
                   WHERE pi.account_id = pla.id
                     AND pi.due_date < CURRENT_DATE
                     AND pi.paid_amount < pi.amount), 0) AS overdue_amount,
         COALESCE((SELECT CURRENT_DATE - MIN(pi.due_date)
                   FROM personal_loan_installments pi
                   WHERE pi.account_id = pla.id
                     AND pi.due_date < CURRENT_DATE
                     AND pi.paid_amount < pi.amount), 0) AS days_past_due,
         (SELECT MIN(pi.due_date)
          FROM personal_loan_installments pi
          WHERE pi.account_id = pla.id
            AND pi.due_date < CURRENT_DATE
            AND pi.paid_amount < pi.amount) AS next_due_date,
         pa.application_data_nonce, pa.application_data_ciphertext,
         pa.application_data_auth_tag
  FROM personal_loan_accounts pla
  JOIN personal_loan_applications pa ON pa.id = pla.application_id`;

function toSummary(
  row: AccountRow,
): PersonalLoanAccountSummary & Required<Pick<PersonalLoanAccountSummary, "product" | "purpose" | "guarantor">> {
  const application = decryptApplication(row);
  const payable = money(row.payable);
  const due = money(row.due);
  return {
    id: row.account_number,
    applicationId: row.application_number,
    memberRecordId: row.member_id,
    memberId: row.member_number,
    customerName: row.applicant_name,
    mobileNumber: row.mobile_number,
    branch: row.branch_name,
    loanDate: dateOnly(row.loan_date),
    amount: money(row.amount),
    interest: money(row.interest),
    payable,
    payment: money(row.payment),
    due,
    status: due <= 0 ? "Closed" : "Active",
    product: application.loan.product,
    purpose: application.purpose,
    guarantor: application.guarantor,
  };
}

function toListSummary(row: AccountRow): PersonalLoanAccountSummary {
  const payable = money(row.payable);
  const due = money(row.due);
  return {
    id: row.account_number,
    applicationId: row.application_number,
    memberRecordId: row.member_id,
    memberId: row.member_number,
    customerName: row.applicant_name,
    mobileNumber: row.mobile_number,
    branch: row.branch_name,
    loanDate: dateOnly(row.loan_date),
    amount: money(row.amount),
    interest: money(row.interest),
    payable,
    payment: money(row.payment),
    due,
    status: due <= 0 ? "Closed" : "Active",
  };
}

function addMonths(dateString: string, count: number): string {
  const [year, month, day] = dateString.split("-").map(Number);
  const firstOfMonth = new Date(Date.UTC(year!, month! - 1 + count, 1));
  const finalDay = new Date(Date.UTC(
    firstOfMonth.getUTCFullYear(),
    firstOfMonth.getUTCMonth() + 1,
    0,
  )).getUTCDate();
  firstOfMonth.setUTCDate(Math.min(day!, finalDay));
  return firstOfMonth.toISOString().slice(0, 10);
}

function addDays(dateString: string, count: number): string {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

function scheduledDates(
  firstDate: string,
  frequency: "Daily" | "Weekly" | "Fortnightly" | "Monthly" | "Custom",
  intervalDays: number | undefined,
  count: number,
  nonWorkingDayAdjustment: string,
): string[] {
  return Array.from({ length: count }, (_, index) => {
    let dueDate: string;
    if (frequency === "Monthly") {
      dueDate = addMonths(firstDate, index);
    } else {
      const interval = frequency === "Daily" ? 1
        : frequency === "Weekly" ? 7
          : frequency === "Fortnightly" ? 14
            : intervalDays;
      if (!interval || interval < 1) {
        throw new PersonalLoanAccountError("A valid interval is required for custom repayment frequency", 409);
      }
      dueDate = addDays(firstDate, interval * index);
    }
    if (nonWorkingDayAdjustment !== "Next working day" &&
        nonWorkingDayAdjustment !== "Previous working day") {
      return dueDate;
    }

    const date = new Date(`${dueDate}T00:00:00.000Z`);
    const direction = nonWorkingDayAdjustment === "Next working day" ? 1 : -1;
    while (date.getUTCDay() === 0 || date.getUTCDay() === 6) {
      date.setUTCDate(date.getUTCDate() + direction);
    }
    return date.toISOString().slice(0, 10);
  });
}

export function buildInstallmentSchedule(
  firstDate: string,
  frequency: "Daily" | "Weekly" | "Fortnightly" | "Monthly" | "Custom",
  intervalDays: number | undefined,
  installmentCount: number,
  payableCents: number,
  standardInstallmentCents: number,
  nonWorkingDayAdjustment: string,
): Array<{ installmentNumber: number; dueDate: string; amountCents: number }> {
  if (
    !Number.isInteger(installmentCount) || installmentCount < 1 ||
    !Number.isSafeInteger(payableCents) || payableCents < installmentCount ||
    !Number.isSafeInteger(standardInstallmentCents) || standardInstallmentCents < 1
  ) {
    throw new PersonalLoanAccountError("Approved application contains invalid repayment terms", 409);
  }
  const dates = scheduledDates(firstDate, frequency, intervalDays, installmentCount, nonWorkingDayAdjustment);
  const regularInstallment = installmentCount > 1 &&
    standardInstallmentCents * (installmentCount - 1) > payableCents
    ? Math.floor(payableCents / installmentCount)
    : standardInstallmentCents;
  let remainingCents = payableCents;
  return dates.map((dueDate, index) => {
    const amountCents = index === installmentCount - 1
      ? remainingCents
      : Math.min(regularInstallment, remainingCents);
    remainingCents -= amountCents;
    return {
      installmentNumber: index + 1,
      dueDate,
      amountCents,
    };
  });
}

export function allocateInstallmentPayment(
  installments: ReadonlyArray<{
    installment_number: number;
    amount: string | number;
    paid_amount: string | number;
  }>,
  paymentCents: number,
  startingInstallmentNumber?: number,
): Array<{ installmentNumber: number; paidAmountCents: number; status: "Pending" | "Partial" | "Paid" }> {
  const startingIndex = startingInstallmentNumber === undefined
    ? 0
    : installments.findIndex(
      installment => installment.installment_number === startingInstallmentNumber,
    );
  if (startingIndex < 0) {
    throw new PersonalLoanAccountError("Selected installment is not available for repayment", 409);
  }
  const allocationOrder = installments.slice(startingIndex);
  const totalDueCents = allocationOrder.reduce(
    (sum, installment) => sum + Math.round((Number(installment.amount) - Number(installment.paid_amount)) * 100),
    0,
  );
  if (paymentCents > totalDueCents) {
    throw new PersonalLoanAccountError("Repayment exceeds the outstanding account balance", 409);
  }
  let remainingCents = paymentCents;
  const allocations: Array<{
    installmentNumber: number;
    paidAmountCents: number;
    status: "Pending" | "Partial" | "Paid";
  }> = [];
  for (const installment of allocationOrder) {
    if (remainingCents === 0) break;
    const installmentAmountCents = Math.round(Number(installment.amount) * 100);
    const paidCents = Math.round(Number(installment.paid_amount) * 100);
    const allocatedCents = Math.min(remainingCents, installmentAmountCents - paidCents);
    if (allocatedCents <= 0) continue;
    const paidAmountCents = paidCents + allocatedCents;
    allocations.push({
      installmentNumber: installment.installment_number,
      paidAmountCents,
      status: paidAmountCents === installmentAmountCents ? "Paid" : "Partial",
    });
    remainingCents -= allocatedCents;
  }
  if (remainingCents !== 0) {
    throw new PersonalLoanAccountError("Repayment could not be fully allocated", 409);
  }
  return allocations;
}

async function findDetail(
  accountNumber: string,
  agentId?: string,
): Promise<PersonalLoanAccountDetail | null> {
  const accountResult = await pool.query<AccountRow>(
    `${accountSelect} WHERE pla.account_number = $1${agentId ? " AND " + assignedToAgent("$2") : ""}`,
    agentId ? [accountNumber, agentId] : [accountNumber],
  );
  const account = accountResult.rows[0];
  if (!account) return null;

  const [scheduleResult, transactionResult] = await Promise.all([
    pool.query<InstallmentRow>(
      `SELECT installment_number, due_date, amount, paid_amount, status
       FROM personal_loan_installments
       WHERE account_id = $1
       ORDER BY installment_number`,
      [account.id],
    ),
    pool.query<TransactionRow>(
      `SELECT id, created_at, amount, payment_method, reference, received_by_name
       FROM personal_loan_repayments
       WHERE account_id = $1
       ORDER BY created_at DESC, id DESC`,
      [account.id],
    ),
  ]);
  return {
    ...toSummary(account),
    collectorId: account.collector_id ?? null,
    officerName: account.officer_name ?? null,
    schedule: scheduleResult.rows.map((row) => ({
      installmentNumber: row.installment_number,
      dueDate: dateOnly(row.due_date),
      amount: money(row.amount),
      paidAmount: money(row.paid_amount),
      status: row.status,
    })),
    transactions: transactionResult.rows.map((row) => ({
      id: row.id,
      date: row.created_at.toISOString().slice(0, 10),
      amount: money(row.amount),
      paymentMethod: row.payment_method,
      reference: row.reference,
      receivedBy: row.received_by_name,
    })),
  };
}

export class PersonalLoanAccountRepository {
  static async findAll(query: {
    page: number;
    limit: number;
    search?: string;
    status?: "Active" | "Closed";
    agentId?: string;
  }): Promise<{ data: PersonalLoanAccountSummary[]; total: number }> {
    const search = query.search?.trim() ?? "";
    const result = await pool.query<AccountRow>(
      `WITH account_rows AS (${accountSelect}${query.agentId ? " WHERE " + assignedToAgent("$5") : ""}),
       account_statuses AS (
         SELECT *, CASE WHEN due <= 0 THEN 'Closed' ELSE 'Active' END AS status
         FROM account_rows
       )
       SELECT account_statuses.*, COUNT(*) OVER() AS total
       FROM account_statuses
       WHERE ($1 = '' OR account_number ILIKE '%' || $1 || '%'
              OR applicant_name ILIKE '%' || $1 || '%'
              OR member_number ILIKE '%' || $1 || '%'
              OR mobile_number ILIKE '%' || $1 || '%'
              OR branch_name ILIKE '%' || $1 || '%')
         AND ($2 = '' OR status = $2)
       ORDER BY loan_date DESC, account_number DESC
       LIMIT $3 OFFSET $4`,
      [search, query.status ?? "", query.limit, (query.page - 1) * query.limit, ...(query.agentId ? [query.agentId] : [])],
    );
    return {
      data: result.rows.map(toListSummary),
      total: Number(result.rows[0]?.total ?? 0),
    };
  }

  static async findOverdue(): Promise<PersonalLoanOverdueAccount[]> {
    const result = await pool.query<AccountRow>(
      `${accountSelect}
       WHERE EXISTS (
         SELECT 1 FROM personal_loan_installments pi
         WHERE pi.account_id = pla.id
           AND pi.due_date < CURRENT_DATE AND pi.paid_amount < pi.amount
       )
       ORDER BY pla.loan_date DESC, pla.account_number DESC`,
    );
    return result.rows.map((row) => {
      const summary = toSummary(row);
      return {
        ...summary,
        overdueAmount: money(row.overdue_amount ?? 0),
        daysPastDue: row.days_past_due ?? 0,
        nextDueDate: row.next_due_date ?? "",
      };
    });
  }

  static async findCollectionInstallments(query: PersonalLoanCollectionQuery): Promise<{
    data: Array<{
      id: string;
      accountId: string;
      accountNo: string;
      memberRecordId: string;
      memberId: string;
      customerName: string;
      mobileNumber: string;
      branch: string;
      product: string;
      installmentNumber: number;
      dueDate: string;
      amount: number;
      paidAmount: number;
      outstanding: number;
      status: "Pending" | "Partial" | "Paid";
      daysPastDue: number;
    }>;
    total: number;
    summary: { scheduled: number; paid: number; outstanding: number };
  }> {
    const offset = (query.page - 1) * query.limit;
    const filterSql = `($1::date IS NULL OR installment.due_date >= $1::date)
      AND ($2::date IS NULL OR installment.due_date <= $2::date)
      AND (
        $3 = 'all' OR
        ($3 = 'unpaid' AND installment.paid_amount < installment.amount) OR
        ($3 = 'overdue' AND installment.due_date <
          (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date
          AND installment.paid_amount < installment.amount) OR
        ($3 = 'paid' AND installment.paid_amount >= installment.amount)
      )
      AND (
        NULLIF($4, '') IS NULL OR
        application.applicant_name ILIKE '%' || $4 || '%' OR
        application.member_number ILIKE '%' || $4 || '%' OR
        application.mobile_number ILIKE '%' || $4 || '%' OR
        account.account_number ILIKE '%' || $4 || '%'
      )`;
    const [result, summaryResult] = await Promise.all([
      pool.query<CollectionRow>(
        `SELECT installment.id, account.id AS account_id,
                account.account_number, application.member_id AS member_record_id,
                application.member_number,
                application.applicant_name AS customer_name,
                application.mobile_number, application.branch_name,
                installment.installment_number, installment.due_date,
                installment.amount, installment.paid_amount,
                installment.amount - installment.paid_amount AS outstanding,
                installment.status,
                GREATEST(
                  (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date - installment.due_date,
                  0
                ) AS days_past_due
         FROM personal_loan_installments installment
         JOIN personal_loan_accounts account ON account.id = installment.account_id
         JOIN personal_loan_applications application ON application.id = account.application_id
         WHERE ${filterSql}
         ORDER BY installment.due_date, account.account_number, installment.installment_number
         LIMIT $5 OFFSET $6`,
        [query.fromDate ?? null, query.toDate ?? null, query.status, query.search ?? "", query.limit, offset],
      ),
      pool.query<{ total: string; scheduled: string | number; paid: string | number; outstanding: string | number }>(
        `SELECT COUNT(*)::text AS total,
                COALESCE(SUM(installment.amount), 0) AS scheduled,
                COALESCE(SUM(installment.paid_amount), 0) AS paid,
                COALESCE(SUM(installment.amount - installment.paid_amount), 0) AS outstanding
         FROM personal_loan_installments installment
         JOIN personal_loan_accounts account ON account.id = installment.account_id
         JOIN personal_loan_applications application ON application.id = account.application_id
         WHERE ${filterSql}`,
        [query.fromDate ?? null, query.toDate ?? null, query.status, query.search ?? ""],
      ),
    ]);
    const summary = summaryResult.rows[0];
    return {
      data: result.rows.map((row) => ({
        id: row.id,
        accountId: row.account_id,
        accountNo: row.account_number,
        memberRecordId: row.member_record_id,
        memberId: row.member_number,
        customerName: row.customer_name,
        mobileNumber: row.mobile_number,
        branch: row.branch_name,
        product: "Personal",
        installmentNumber: row.installment_number,
        dueDate: dateOnly(row.due_date),
        amount: money(row.amount),
        paidAmount: money(row.paid_amount),
        outstanding: money(row.outstanding),
        status: row.status,
        daysPastDue: row.days_past_due,
      })),
      total: Number(summary?.total ?? 0),
      summary: {
        scheduled: money(summary?.scheduled ?? 0),
        paid: money(summary?.paid ?? 0),
        outstanding: money(summary?.outstanding ?? 0),
      },
    };
  }

  static async findRepayments(query: {
    fromDate?: string;
    toDate?: string;
    page: number;
    limit: number;
  }): Promise<{
    data: Array<{
      id: string;
      accountNo: string;
      memberId: string;
      customerName: string;
      branch: string;
      date: string;
      amount: number;
      paymentMethod: PersonalLoanPaymentMethod;
      reference: string | null;
      receivedBy: string;
    }>;
    total: number;
    totalAmount: number;
  }> {
    const filterSql = `($1::date IS NULL OR repayment.created_at >=
        ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata'))
      AND ($2::date IS NULL OR repayment.created_at <
        (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'))`;
    const [result, summaryResult] = await Promise.all([
      pool.query<CollectionPaymentRow>(
        `SELECT repayment.id, account.account_number, application.member_number,
                application.applicant_name AS customer_name,
                application.branch_name, repayment.created_at, repayment.amount,
                repayment.payment_method, repayment.reference,
                repayment.received_by_name
         FROM personal_loan_repayments repayment
         JOIN personal_loan_accounts account ON account.id = repayment.account_id
         JOIN personal_loan_applications application ON application.id = account.application_id
         WHERE ${filterSql}
         ORDER BY repayment.created_at DESC, repayment.id DESC
         LIMIT $3 OFFSET $4`,
        [query.fromDate ?? null, query.toDate ?? null, query.limit, (query.page - 1) * query.limit],
      ),
      pool.query<{ total: string; total_amount: string | number }>(
        `SELECT COUNT(*)::text AS total,
                COALESCE(SUM(repayment.amount), 0) AS total_amount
         FROM personal_loan_repayments repayment
         WHERE ${filterSql}`,
        [query.fromDate ?? null, query.toDate ?? null],
      ),
    ]);
    const summary = summaryResult.rows[0];
    return {
      data: result.rows.map((row) => ({
        id: row.id,
        accountNo: row.account_number,
        memberId: row.member_number,
        customerName: row.customer_name,
        branch: row.branch_name,
        date: row.created_at.toISOString(),
        amount: money(row.amount),
        paymentMethod: row.payment_method,
        reference: row.reference,
        receivedBy: row.received_by_name,
      })),
      total: Number(summary?.total ?? 0),
      totalAmount: money(summary?.total_amount ?? 0),
    };
  }

  static async findById(accountNumber: string, agentId?: string): Promise<PersonalLoanAccountDetail | null> {
    return findDetail(accountNumber, agentId);
  }

  static async createFromApprovedApplication(
    applicationNumber: string,
    input: PersonalLoanDisbursementBody,
    actorId: string,
  ): Promise<PersonalLoanAccountDetail> {
    const client = await pool.connect();
    let released = false;
    const releaseClient = () => {
      if (released) return;
      client.release();
      released = true;
    };
    try {
      await client.query("BEGIN");
      const result = await client.query<DisbursementApplicationRow>(
        `SELECT pa.id, pa.application_number, pa.member_id, pa.member_number,
                pa.status, pa.applicant_name, pa.mobile_number, pa.branch_name,
                pa.requested_amount, pa.application_date,
                pa.application_data_nonce, pa.application_data_ciphertext,
                pa.application_data_auth_tag, pa.created_at, pa.submitted_at,
                creator.name AS created_by_name, pa.activity, pa.internal_notes,
                pa.verification_status, pa.verification_officer,
                pa.verification_result, pa.current_approval_level,
                pa.assigned_approver, pa.application_decision,
                pa.application_decision_by, pa.application_decision_by_name,
                pa.application_decision_at, pa.application_decision_note,
                pa.disbursement_decision, pa.disbursement_decision_by,
                pa.disbursement_decision_by_name, pa.disbursement_decision_at,
                pa.disbursement_decision_note,
                (SELECT proof.status
                 FROM personal_loan_disbursement_proofs AS proof
                 WHERE proof.application_id = pa.id AND proof.is_current
                 LIMIT 1) AS disbursement_proof_status
         FROM personal_loan_applications pa
         JOIN users creator ON creator.id = pa.created_by
         WHERE pa.application_number = $1
         FOR UPDATE OF pa`,
        [applicationNumber],
      );
      const row = result.rows[0];
      if (!row) {
        throw new PersonalLoanAccountError("Personal loan application not found", 404);
      }

      if (row.status === "Disbursed") {
        const existing = await client.query<{ account_number: string }>(
          "SELECT account_number FROM personal_loan_accounts WHERE application_id = $1",
          [row.id],
        );
        if (!existing.rows[0]) {
          throw new PersonalLoanAccountError("Disbursed application has no loan account", 409);
        }
        await client.query("COMMIT");
        releaseClient();
        const detail = await findDetail(existing.rows[0].account_number);
        if (!detail) throw new Error("Disbursed personal loan account could not be loaded");
        return detail;
      }
      if (row.status !== "Pending Disbursement") {
        throw new PersonalLoanAccountError("Only applications pending disbursement can be disbursed", 409);
      }
      const proof = await client.query<{ id: string }>(
        `SELECT id
         FROM personal_loan_disbursement_proofs
         WHERE application_id = $1 AND is_current AND status = 'Uploaded'
         FOR UPDATE`,
        [row.id],
      );
      if (!proof.rows[0]) {
        throw new PersonalLoanAccountError(
          "A completed disbursement proof image is required before approval",
          409,
        );
      }

      const application = decryptApplication(row);
      const amountCents = cents(application.requestedAmount);
      const interestCents = Math.round(application.interest.estimatedInterest * 100);
      const payableCents = Math.round(application.interest.estimatedTotalRepayment * 100);
      const installmentCount = application.repayment.numberOfInstalments;
      const standardInstallmentCents = Math.round(application.interest.estimatedInstalment * 100);
      if (
        !Number.isSafeInteger(interestCents) || interestCents < 0 ||
        !Number.isSafeInteger(payableCents) || payableCents <= 0 ||
        !Number.isSafeInteger(standardInstallmentCents) || standardInstallmentCents <= 0 ||
        !Number.isInteger(installmentCount) || installmentCount < 1 ||
        installmentCount > payableCents
      ) {
        throw new PersonalLoanAccountError("Approved application contains invalid repayment terms", 409);
      }
      const loanDate = input.disbursementDate ?? new Date().toISOString().slice(0, 10);
      const accountResult = await client.query<{ id: string; account_number: string }>(
        `INSERT INTO personal_loan_accounts
           (application_id, loan_date, amount, interest, payable)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, account_number`,
        [
          row.id,
          loanDate,
          (amountCents / 100).toFixed(2),
          (interestCents / 100).toFixed(2),
          (payableCents / 100).toFixed(2),
        ],
      );
      const account = accountResult.rows[0];
      if (!account) throw new Error("Personal loan account insert did not return a record");

      const schedule = buildInstallmentSchedule(
        application.repayment.firstRepaymentDate,
        application.repayment.frequency,
        application.repayment.customIntervalDays,
        installmentCount,
        payableCents,
        standardInstallmentCents,
        application.repayment.nonWorkingDayAdjustment,
      );
      const values: string[] = [];
      const parameters: Array<string | number> = [];
      schedule.forEach(({ dueDate, installmentNumber, amountCents }, index) => {
        const firstParameter = index * 4;
        values.push(
          `($${firstParameter + 1}, $${firstParameter + 2}, $${firstParameter + 3}, $${firstParameter + 4})`,
        );
        parameters.push(
          account.id,
          installmentNumber,
          dueDate,
          (amountCents / 100).toFixed(2),
        );
      });
      await client.query(
        `INSERT INTO personal_loan_installments
           (account_id, installment_number, due_date, amount)
         VALUES ${values.join(", ")}`,
        parameters,
      );

      const actorResult = await client.query<{ name: string }>(
        "SELECT name FROM users WHERE id = $1",
        [actorId],
      );
      const actorName = actorResult.rows[0]?.name;
      if (!actorName) throw new Error("The authenticated user could not be loaded");
      const activity: PersonalLoanApplicationActivity = {
        action: "Loan disbursed",
        actor: actorName,
        date: new Date().toISOString(),
      };
      await client.query(
        `UPDATE personal_loan_applications
         SET status = 'Disbursed',
             current_approval_level = 'Disbursed',
             disbursement_decision = 'Approved',
             disbursement_decision_by = $3,
             disbursement_decision_by_name = $4,
             disbursement_decision_at = $5,
             activity = activity || jsonb_build_array($2::jsonb),
             updated_at = NOW()
         WHERE id = $1`,
        [row.id, JSON.stringify(activity), actorId, actorName, new Date(activity.date)],
      );
      await enqueueLoanDisbursed(client, row.member_id, account.id);
      await client.query("COMMIT");
      releaseClient();
      const detail = await findDetail(account.account_number);
      if (!detail) throw new Error("Created personal loan account could not be loaded");
      return detail;
    } catch (error) {
      if (!released) await client.query("ROLLBACK");
      throw error;
    } finally {
      releaseClient();
    }
  }

  // Both direct panel payments and approved mobile entries post inside the caller's transaction.
  static async postRepayment(
    client: PoolClient,
    accountNumber: string,
    input: PersonalLoanRepaymentBody,
    actorId: string,
  ): Promise<string> {
    const paymentCents = cents(input.amount);
    const accountResult = await client.query<{ id: string }>(
      `SELECT id FROM personal_loan_accounts
       WHERE account_number = $1
       FOR UPDATE`,
      [accountNumber],
    );
    const account = accountResult.rows[0];
    if (!account) {
      throw new PersonalLoanAccountError("Personal loan account not found", 404);
    }
    const installments = await client.query<InstallmentRow>(
      `SELECT installment_number, due_date, amount, paid_amount, status
       FROM personal_loan_installments
       WHERE account_id = $1
       ORDER BY installment_number
       FOR UPDATE`,
      [account.id],
    );
    const allocations = allocateInstallmentPayment(installments.rows, paymentCents);
    const actorResult = await client.query<{ name: string }>(
      "SELECT name FROM users WHERE id = $1",
      [actorId],
    );
    const actorName = actorResult.rows[0]?.name;
    if (!actorName) throw new Error("The authenticated user could not be loaded");
    const repayment = await client.query<{ id: string }>(
      `INSERT INTO personal_loan_repayments
         (account_id, amount, payment_method, reference, notes, received_by, received_by_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        account.id,
        (paymentCents / 100).toFixed(2),
        input.paymentMethod,
        input.reference?.trim() || null,
        input.notes?.trim() || null,
        actorId,
        actorName,
      ],
    );

    for (const allocation of allocations) {
      await client.query(
        `UPDATE personal_loan_installments
         SET paid_amount = $3,
             status = $4
         WHERE account_id = $1 AND installment_number = $2`,
        [
          account.id,
          allocation.installmentNumber,
          (allocation.paidAmountCents / 100).toFixed(2),
          allocation.status,
        ],
      );
    }
    await enqueueRepaymentReceived(client, repayment.rows[0]!.id);
    return repayment.rows[0]!.id;
  }

  static async recordRepayment(
    accountNumber: string,
    input: PersonalLoanRepaymentBody,
    actorId: string,
  ): Promise<PersonalLoanAccountDetail> {
    const client = await pool.connect();
    let released = false;
    const releaseClient = () => {
      if (released) return;
      client.release();
      released = true;
    };
    try {
      await client.query("BEGIN");
      await this.postRepayment(client, accountNumber, input, actorId);
      await client.query("COMMIT");
      releaseClient();
      const detail = await findDetail(accountNumber);
      if (!detail) throw new Error("Repaid personal loan account could not be loaded");
      return detail;
    } catch (error) {
      if (!released) await client.query("ROLLBACK");
      throw error;
    } finally {
      releaseClient();
    }
  }
}
