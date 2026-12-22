import { pool } from "../../shared/database/pool";

export type RDFrequency = "Daily" | "Weekly" | "Monthly" | "Yearly";
export type RDStatus = "Draft" | "Active" | "Overdue" | "Matured" | "Closed";
export type RDPaymentMethod = "Cash" | "Bank transfer" | "UPI" | "Cheque";

export interface RDCreateInput {
  memberId: string;
  nomineeName: string;
  nomineeRelationship: string;
  nomineeDateOfBirth: string;
  nomineeProof: string;
  nomineeProofReference?: string;
  productName: string;
  installmentAmount: number;
  frequency: RDFrequency;
  annualRate: number;
  tenurePeriods: number;
  lockPeriod: number;
  lockPeriodFrequency: RDFrequency;
  gracePeriodDays: number;
  startDate: string;
  collectedById?: string;
  status: "Draft" | "Active";
}

export interface RDCollectionInput {
  paymentMethod: RDPaymentMethod;
  reference?: string;
  idempotencyKey: string;
}

export interface RDCloseInput {
  type: "Maturity" | "Early";
  reference: string;
  reason?: string;
}

export class RDRepositoryError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "RDRepositoryError";
  }
}

interface RDAccountRow {
  id: string;
  account_number: string;
  created_at: Date | string;
  product_name: string;
  installment_amount: string | number;
  frequency: RDFrequency;
  annual_rate: string | number;
  tenure_periods: number;
  lock_period: number;
  lock_period_frequency: RDFrequency;
  grace_period_days: number;
  start_date: Date | string;
  maturity_date: Date | string;
  maturity_amount: string | number;
  interest_earned: string | number;
  paid_installments: number;
  status: RDStatus;
  payout_amount: string | number | null;
  days_overdue: number;
  next_due_date: Date | string | null;
  member_id: string;
  member_name: string;
  member_number: string;
  member_mobile: string | null;
  branch_name: string;
  nominee_name?: string | null;
  nominee_relationship?: string | null;
  nominee_dob?: Date | string | null;
  nominee_proof?: string | null;
  collected_by_name?: string | null;
}

const accountSelect = `
  SELECT account.id, account.account_number, account.created_at, account.product_name,
         account.installment_amount, account.frequency, account.annual_rate,
         account.tenure_periods, account.lock_period,
         account.lock_period_frequency, account.grace_period_days,
         account.start_date, account.maturity_date, account.maturity_amount,
         account.interest_earned, account.paid_installments,
         account.payout_amount, account.collected_by_name,
         member.id AS member_id, member.name AS member_name,
         member.member_number, personal.mobile_number AS member_mobile,
         COALESCE(branch.name, '') AS branch_name,
         next_installment.due_date AS next_due_date,
         CASE
           WHEN account.status IN ('Draft', 'Closed') THEN account.status
           WHEN account.paid_installments = account.tenure_periods
             AND account.maturity_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date THEN 'Matured'
           WHEN next_installment.due_date + account.grace_period_days
             < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date THEN 'Overdue'
           ELSE 'Active'
         END AS status,
         CASE
           WHEN next_installment.due_date IS NULL THEN 0
           ELSE GREATEST(
             (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date - next_installment.due_date,
             0
           )
         END AS days_overdue
  FROM rd_accounts account
  JOIN users member ON member.id = account.member_id
  LEFT JOIN member_personal_information personal ON personal.user_id = member.id
  LEFT JOIN branches branch ON branch.id = account.branch_id
  LEFT JOIN LATERAL (
    SELECT due.due_date
    FROM rd_installments due
    WHERE due.account_id = account.id AND due.status <> 'Collected'
    ORDER BY due.installment_number
    LIMIT 1
  ) next_installment ON TRUE`;

function localDate(value: Date | string): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
}

function businessDate(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function isValidDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCFullYear() === Number(match[1])
    && date.getUTCMonth() === Number(match[2]) - 1
    && date.getUTCDate() === Number(match[3]);
}

function addMonths(dateString: string, count: number): string {
  const [year = 0, month = 1, day = 1] = dateString.split("-").map(Number);
  const targetMonth = month - 1 + count;
  const targetYear = year + Math.floor(targetMonth / 12);
  const normalizedMonth = ((targetMonth % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  return `${targetYear}-${String(normalizedMonth + 1).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

function addFrequencyPeriods(dateString: string, periods: number, frequency: RDFrequency): string {
  if (frequency === "Monthly") return addMonths(dateString, periods);
  if (frequency === "Yearly") return addMonths(dateString, periods * 12);
  const [year = 0, month = 1, day = 1] = dateString.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + periods * (frequency === "Daily" ? 1 : 7));
  return date.toISOString().slice(0, 10);
}

export function calculateMaturity(
  installmentAmount: number,
  annualRate: number,
  periods: number,
  frequency: RDFrequency,
  startDate: string,
): { maturityDate: string; maturityAmount: number; interestEarned: number } {
  const maturityDate = addFrequencyPeriods(startDate, periods, frequency);
  const quarterlyRate = annualRate / 400;
  let maturityAmount = 0;
  for (let index = 0; index < periods; index += 1) {
    const depositDate = addFrequencyPeriods(startDate, index, frequency);
    const investedDays = Math.max(
      0,
      Math.round((Date.parse(`${maturityDate}T00:00:00Z`) - Date.parse(`${depositDate}T00:00:00Z`)) / 86_400_000),
    );
    maturityAmount += installmentAmount * Math.pow(1 + quarterlyRate, investedDays / 91.25);
  }
  const totalDeposited = installmentAmount * periods;
  const roundedAmount = money(maturityAmount);
  return {
    maturityDate,
    maturityAmount: roundedAmount,
    interestEarned: money(Math.max(0, roundedAmount - totalDeposited)),
  };
}

function money(value: string | number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function calculateEarlyClosurePayout(
  payments: Array<{ amount: string | number; receivedAt: Date | string }>,
  annualRate: number,
  asOfDate: string,
): number {
  const reducedRate = Math.max(0, annualRate - 1);
  const quarterlyRate = reducedRate / 400;
  return money(payments.reduce((total, payment) => {
    const receivedDate = payment.receivedAt instanceof Date
      ? payment.receivedAt.toISOString().slice(0, 10)
      : payment.receivedAt.slice(0, 10);
    const daysInvested = Math.max(
      0,
      Math.floor((Date.parse(`${asOfDate}T00:00:00Z`) - Date.parse(`${receivedDate}T00:00:00Z`)) / 86_400_000),
    );
    return total + Number(payment.amount) * Math.pow(1 + quarterlyRate, daysInvested / 91.25);
  }, 0));
}

function mapAccount(row: RDAccountRow, nominee?: {
  nominee_name: string | null;
  nominee_relationship: string | null;
  nominee_dob: Date | string | null;
  nominee_proof: string | null;
}): Record<string, unknown> {
  return {
    id: row.account_number,
    member: {
      id: row.member_id,
      name: row.member_name,
      mobile: row.member_mobile ?? "",
      branch: row.branch_name,
      groupName: "",
      kycStatus: "Verified",
    },
    nomineeName: nominee?.nominee_name ?? "",
    nomineeRelationship: nominee?.nominee_relationship ?? "",
    nomineeDateOfBirth: nominee?.nominee_dob ? localDate(nominee.nominee_dob) : "",
    nomineeProof: nominee?.nominee_proof ?? "",
    productName: row.product_name,
    installmentAmount: money(row.installment_amount),
    frequency: row.frequency,
    annualRate: money(row.annual_rate),
    tenurePeriods: row.tenure_periods,
    lockPeriod: row.lock_period,
    lockPeriodFrequency: row.lock_period_frequency,
    gracePeriodDays: row.grace_period_days,
    startDate: localDate(row.start_date),
    maturityDate: localDate(row.maturity_date),
    maturityAmount: money(row.maturity_amount),
    interestEarned: money(row.interest_earned),
    paidInstallments: row.paid_installments,
    collectedBy: row.collected_by_name ?? "",
    status: row.status,
    daysOverdue: Number(row.days_overdue),
    nextDueDate: row.next_due_date ? localDate(row.next_due_date) : null,
    payoutAmount: row.payout_amount === null ? undefined : money(row.payout_amount),
  };
}

function validateCreateInput(input: RDCreateInput): void {
  if (!["Daily", "Weekly", "Monthly", "Yearly"].includes(input.frequency)
    || !["Daily", "Weekly", "Monthly", "Yearly"].includes(input.lockPeriodFrequency)) {
    throw new RDRepositoryError("Invalid RD frequency.", 400);
  }
  if (!Number.isFinite(input.installmentAmount) || input.installmentAmount < 100
    || Math.round(input.installmentAmount * 100) % 100 !== 0) {
    throw new RDRepositoryError("Instalment amount must be at least ₹100 and in ₹100 increments.", 400);
  }
  if (!Number.isInteger(input.tenurePeriods) || input.tenurePeriods < 1 || input.tenurePeriods > 1000) {
    throw new RDRepositoryError("Tenure must be between 1 and 1000 periods.", 400);
  }
  if (!Number.isFinite(input.annualRate) || input.annualRate < 0 || input.annualRate > 30) {
    throw new RDRepositoryError("Annual rate must be between 0% and 30%.", 400);
  }
  if (!Number.isInteger(input.lockPeriod) || input.lockPeriod < 0 || input.lockPeriod > 1000) {
    throw new RDRepositoryError("Lock period must be between 0 and 1000 periods.", 400);
  }
  if (!Number.isInteger(input.gracePeriodDays) || input.gracePeriodDays < 0 || input.gracePeriodDays > 30) {
    throw new RDRepositoryError("Grace period must be between 0 and 30 days.", 400);
  }
  if (!isValidDate(input.startDate) || !isValidDate(input.nomineeDateOfBirth)) {
    throw new RDRepositoryError("Enter valid start and nominee birth dates.", 400);
  }
  if (input.nomineeDateOfBirth > businessDate()) {
    throw new RDRepositoryError("Nominee date of birth cannot be in the future.", 400);
  }
  if (!input.memberId || !input.productName.trim() || !input.nomineeName.trim()
    || !input.nomineeRelationship.trim() || !input.nomineeProof.trim()) {
    throw new RDRepositoryError("Member, product and complete nominee details are required.", 400);
  }
  if (input.nomineeName.length > 200 || input.nomineeRelationship.length > 40
    || input.nomineeProof.length > 40 || input.productName.length > 200) {
    throw new RDRepositoryError("One or more RD account fields are too long.", 400);
  }
}

export class TermDepositRepository {
  static async listMembers(search = ""): Promise<Array<{
    id: string;
    name: string;
    mobile: string;
    branch: string;
    groupName: string;
    kycStatus: "Verified" | "Pending";
  }>> {
    const result = await pool.query<{
      id: string;
      name: string;
      mobile: string | null;
      branch_name: string;
      group_name: string | null;
      kyc_status: string | null;
    }>(
      `SELECT u.id, u.name, personal.mobile_number AS mobile,
              COALESCE(branch.name, '') AS branch_name,
              assignment.group_name,
              kyc.kyc_status
       FROM users u
       LEFT JOIN member_personal_information personal ON personal.user_id = u.id
       LEFT JOIN branches branch ON branch.id = u.branch_id
       LEFT JOIN member_kyc kyc ON kyc.user_id = u.id
       LEFT JOIN member_assignments assignment ON assignment.user_id = u.id
       WHERE u.role = 'member'
         AND u.member_number IS NOT NULL
         AND COALESCE(u.member_status, u.registration_status, '') <> 'inactive'
         AND (
           $1 = '' OR u.name ILIKE '%' || $1 || '%'
           OR u.member_number ILIKE '%' || $1 || '%'
           OR COALESCE(personal.mobile_number, '') ILIKE '%' || $1 || '%'
         )
       ORDER BY u.name, u.member_number
       LIMIT 100`,
      [search.trim()],
    );
    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      mobile: row.mobile ?? "",
      branch: row.branch_name,
      groupName: row.group_name ?? "",
      kycStatus: row.kyc_status?.toLowerCase() === "verified" ? "Verified" : "Pending",
    }));
  }

  static async listCollectors(): Promise<Array<{ id: string; name: string }>> {
    const result = await pool.query<{ id: string; name: string }>(
      `SELECT id, name
       FROM users
       WHERE (role = 'admin' OR (role = 'employee' AND employee_status = 'active'))
       ORDER BY name`,
    );
    return result.rows;
  }

  static async create(input: RDCreateInput, actorId: string): Promise<Record<string, unknown>> {
    validateCreateInput(input);
    const maturity = calculateMaturity(
      input.installmentAmount,
      input.annualRate,
      input.tenurePeriods,
      input.frequency,
      input.startDate,
    );
    if (addFrequencyPeriods(input.startDate, input.lockPeriod, input.lockPeriodFrequency) > maturity.maturityDate) {
      throw new RDRepositoryError("Lock period cannot be longer than the RD tenure.", 400);
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const member = await client.query<{
        id: string;
        branch_id: string;
        kyc_status: string | null;
      }>(
        `SELECT u.id, u.branch_id, kyc.kyc_status
         FROM users u
         LEFT JOIN member_kyc kyc ON kyc.user_id = u.id
         WHERE u.id = $1 AND u.role = 'member' AND u.member_number IS NOT NULL
           AND COALESCE(u.member_status, u.registration_status, '') <> 'inactive'
         FOR UPDATE OF u`,
        [input.memberId],
      );
      const memberRow = member.rows[0];
      if (!memberRow) throw new RDRepositoryError("Member not found or inactive.", 404);
      if (memberRow.kyc_status?.toLowerCase() !== "verified") {
        throw new RDRepositoryError("Only KYC-verified members can open an RD account.", 400);
      }

      let collectorName: string | null = null;
      if (input.collectedById) {
        const collector = await client.query<{ name: string }>(
          `SELECT name FROM users
           WHERE id = $1 AND (
             role = 'admin' OR (role = 'employee' AND employee_status = 'active')
           )`,
          [input.collectedById],
        );
        if (!collector.rows[0]) throw new RDRepositoryError("Selected collector is not active.", 400);
        collectorName = collector.rows[0].name;
      }

      const created = await client.query<{ account_number: string }>(
        `INSERT INTO rd_accounts
           (member_id, branch_id, product_name, installment_amount, frequency,
            annual_rate, tenure_periods, lock_period, lock_period_frequency,
            grace_period_days, start_date, maturity_date, maturity_amount,
            interest_earned, collected_by, collected_by_name, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         RETURNING account_number`,
        [
          memberRow.id,
          memberRow.branch_id,
          input.productName.trim(),
          input.installmentAmount,
          input.frequency,
          input.annualRate,
          input.tenurePeriods,
          input.lockPeriod,
          input.lockPeriodFrequency,
          input.gracePeriodDays,
          input.startDate,
          maturity.maturityDate,
          maturity.maturityAmount,
          maturity.interestEarned,
          input.collectedById ?? null,
          collectorName,
          input.status,
          actorId,
        ],
      );
      const createdAccount = created.rows[0];
      if (!createdAccount) throw new Error("RD account insert did not return an account number.");
      const accountNumber = createdAccount.account_number;
      const insertedAccount = await client.query<{ id: string }>(
        "SELECT id FROM rd_accounts WHERE account_number = $1",
        [accountNumber],
      );
      const insertedAccountRow = insertedAccount.rows[0];
      if (!insertedAccountRow) throw new Error("Created RD account could not be found.");
      const accountId = insertedAccountRow.id;
      await client.query(
        `INSERT INTO rd_nominees
           (account_id, name, relationship, date_of_birth, proof_type, proof_reference)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          accountId,
          input.nomineeName.trim(),
          input.nomineeRelationship.trim(),
          input.nomineeDateOfBirth,
          input.nomineeProof.trim(),
          input.nomineeProofReference?.trim() || null,
        ],
      );
      for (let period = 1; period <= input.tenurePeriods; period += 1) {
        await client.query(
          `INSERT INTO rd_installments (account_id, installment_number, due_date, amount)
           VALUES ($1,$2,$3,$4)`,
          [accountId, period, addFrequencyPeriods(input.startDate, period - 1, input.frequency), input.installmentAmount],
        );
      }
      await client.query("COMMIT");
      const detail = await TermDepositRepository.getAccount(accountNumber);
      if (!detail) throw new Error("Created RD account could not be reloaded.");
      return detail.account;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  static async listAccounts(query: {
    search?: string;
    branch?: string;
    status?: string;
    memberId?: string;
    page: number;
    limit: number;
  }): Promise<{
    data: Record<string, unknown>[];
    total: number;
    page: number;
    limit: number;
    summary: {
      totalAccounts: number;
      activeCount: number;
      overdueCount: number;
      maturedCount: number;
      maturingSoonCount: number;
      annualizedDeposits: number;
      portfolioValue: number;
      branches: string[];
    };
  }> {
    const result = await pool.query<{
      data: RDAccountRow[] | null;
      total: string | number;
      total_accounts: string | number;
      active_count: string | number;
      overdue_count: string | number;
      matured_count: string | number;
      maturing_soon_count: string | number;
      annualized_deposits: string | number | null;
      portfolio_value: string | number | null;
      branches: string[] | null;
    }>(
      `WITH account_rows AS (${accountSelect}),
       filtered_rows AS (
         SELECT *
         FROM account_rows
         WHERE ($1 = '' OR account_number ILIKE '%' || $1 || '%'
                OR member_name ILIKE '%' || $1 || '%'
                OR member_number ILIKE '%' || $1 || '%'
                OR COALESCE(member_mobile, '') ILIKE '%' || $1 || '%')
           AND ($2 = '' OR branch_name = $2)
           AND ($3 = '' OR ($3 = 'Open' AND status IN ('Active', 'Overdue'))
                OR ($3 = 'Maturity' AND status IN ('Active', 'Overdue', 'Matured'))
                OR status = $3)
           AND ($4::uuid IS NULL OR member_id = $4::uuid)
       ),
       summary AS (
         SELECT COUNT(*) AS total,
                COUNT(*) FILTER (WHERE status <> 'Draft') AS total_accounts,
                COUNT(*) FILTER (WHERE status IN ('Active', 'Overdue')) AS active_count,
                COUNT(*) FILTER (WHERE status = 'Overdue') AS overdue_count,
                COUNT(*) FILTER (WHERE status = 'Matured') AS matured_count,
                COUNT(*) FILTER (
                  WHERE status IN ('Active', 'Overdue')
                    AND maturity_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date + 45
                ) AS maturing_soon_count,
                COALESCE(SUM(
                  CASE WHEN status IN ('Active', 'Overdue') THEN installment_amount * CASE frequency
                    WHEN 'Daily' THEN 365
                    WHEN 'Weekly' THEN 52
                    WHEN 'Monthly' THEN 12
                    WHEN 'Yearly' THEN 1
                  END ELSE 0 END
                ), 0) AS annualized_deposits,
                COALESCE(SUM(CASE WHEN status IN ('Active', 'Overdue') THEN maturity_amount ELSE 0 END), 0) AS portfolio_value
         FROM filtered_rows
       )
       SELECT summary.*,
              (SELECT COALESCE(
                 ARRAY_AGG(DISTINCT branch_name) FILTER (WHERE branch_name <> ''),
                 ARRAY[]::text[]
               ) FROM account_rows) AS branches,
              COALESCE((
                SELECT json_agg(to_jsonb(page_rows))
                FROM (
                  SELECT * FROM filtered_rows
                  ORDER BY created_at DESC
                  LIMIT $5 OFFSET $6
                ) page_rows
              ), '[]'::json) AS data
       FROM summary`,
      [
        query.search?.trim() ?? "",
        query.branch ?? "",
        query.status ?? "",
        query.memberId?.trim() || null,
        query.limit,
        (query.page - 1) * query.limit,
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error("RD account listing query returned no summary row.");
    const data = row.data ?? [];
    return {
      data: data.map((account) => mapAccount(account)),
      total: Number(row.total),
      page: query.page,
      limit: query.limit,
      summary: {
        totalAccounts: Number(row.total_accounts),
        activeCount: Number(row.active_count),
        overdueCount: Number(row.overdue_count),
        maturedCount: Number(row.matured_count),
        maturingSoonCount: Number(row.maturing_soon_count),
        annualizedDeposits: money(row.annualized_deposits ?? 0),
        portfolioValue: money(row.portfolio_value ?? 0),
        branches: row.branches ?? [],
      },
    };
  }

  static async getAccount(accountNumber: string): Promise<{
    account: Record<string, unknown>;
    payments: Record<string, unknown>[];
  } | null> {
    const result = await pool.query<RDAccountRow & {
      nominee_name: string | null;
      nominee_relationship: string | null;
      nominee_dob: Date | string | null;
      nominee_proof: string | null;
    }>(
      `${accountSelect}
       LEFT JOIN rd_nominees nominee ON nominee.account_id = account.id
       WHERE account.account_number = $1`,
      [accountNumber],
    );
    const row = result.rows[0];
    if (!row) return null;
    const [scheduleResult, paymentResult] = await Promise.all([
      pool.query<{
        installment_number: number;
        due_date: Date | string;
        amount: string | number;
        status: "Due" | "Overdue" | "Collected";
        collected_at: Date | null;
      }>(
        `SELECT installment_number, due_date, amount, status, collected_at
         FROM rd_installments WHERE account_id = $1 ORDER BY installment_number`,
        [row.id],
      ),
      pool.query<{
        id: string;
        received_at: Date;
        amount: string | number;
        payment_method: RDPaymentMethod;
        reference: string | null;
        received_by_name: string;
      }>(
        `SELECT id, received_at, amount, payment_method, reference, received_by_name
         FROM rd_payments WHERE account_id = $1
         ORDER BY received_at DESC, id DESC`,
        [row.id],
      ),
    ]);
    const today = businessDate();
    const schedule = scheduleResult.rows.map((item) => {
      const dueDate = localDate(item.due_date);
      const graceEnds = addFrequencyPeriods(dueDate, Number(row.grace_period_days), "Daily");
      return {
        number: item.installment_number,
        dueDate,
        amount: money(item.amount),
        status: item.status === "Collected"
          ? dueDate === today ? "Today, collected" : "Collected"
          : graceEnds < today ? "Overdue" : "Due",
        collectedAt: item.collected_at?.toISOString() ?? null,
      };
    });
    const payments = paymentResult.rows.map((item) => ({
      id: item.id,
      date: item.received_at.toISOString(),
      amount: money(item.amount),
      paymentMethod: item.payment_method,
      reference: item.reference ?? undefined,
      receivedBy: item.received_by_name,
    }));
    const account = mapAccount(row, row);
    Object.assign(account, {
      schedule,
      payments,
      nextDueDate: schedule.find((item) => item.status !== "Collected")?.dueDate ?? null,
      totalCollected: money(paymentResult.rows.reduce((sum, payment) => sum + Number(payment.amount), 0)),
      closure: await TermDepositRepository.getClosure(row.id),
    });
    return { account, payments };
  }

  static async collect(
    accountNumber: string,
    input: RDCollectionInput,
    actorId: string,
  ): Promise<{ account: Record<string, unknown>; payment: Record<string, unknown> }> {
    if (!["Cash", "Bank transfer", "UPI", "Cheque"].includes(input.paymentMethod)) {
      throw new RDRepositoryError("Invalid payment method.", 400);
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.idempotencyKey)) {
      throw new RDRepositoryError("A valid collection request ID is required.", 400);
    }
    if (input.reference && input.reference.length > 200) {
      throw new RDRepositoryError("Payment reference must not exceed 200 characters.", 400);
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<{
        id: string;
        status: RDStatus;
      }>(
        `SELECT id, status FROM rd_accounts WHERE account_number = $1 FOR UPDATE`,
        [accountNumber],
      );
      const account = locked.rows[0];
      if (!account) throw new RDRepositoryError("RD account not found.", 404);
      const existing = await client.query<{
        account_id: string;
        id: string;
        amount: string | number;
        payment_method: RDPaymentMethod;
        reference: string | null;
        received_at: Date;
        received_by_name: string;
      }>(
        `SELECT payment.account_id, payment.id, payment.amount,
                payment.payment_method, payment.reference, payment.received_at,
                payment.received_by_name
         FROM rd_payments payment
         JOIN rd_accounts account ON account.id = payment.account_id
         WHERE account.account_number = $1 AND payment.idempotency_key = $2`,
        [accountNumber, input.idempotencyKey],
      );
      if (existing.rows[0]) {
        if (
          existing.rows[0].payment_method !== input.paymentMethod
          || existing.rows[0].reference !== (input.reference?.trim() || null)
        ) {
          throw new RDRepositoryError("This collection request ID was already used with different details.", 409);
        }
        await client.query("COMMIT");
        const account = await TermDepositRepository.getAccount(accountNumber);
        return {
          account: account?.account ?? {},
          payment: {
            id: existing.rows[0].id,
            amount: money(existing.rows[0].amount),
            paymentMethod: existing.rows[0].payment_method,
            reference: existing.rows[0].reference,
            date: existing.rows[0].received_at.toISOString(),
            receivedBy: existing.rows[0].received_by_name,
          },
        };
      }
      if (account.status !== "Active") {
        throw new RDRepositoryError("Only active RD accounts can receive collections.", 400);
      }
      const due = await client.query<{
        id: string;
        due_date: Date | string;
        amount: string | number;
      }>(
        `SELECT id, due_date, amount FROM rd_installments
         WHERE account_id = $1 AND status <> 'Collected'
         ORDER BY installment_number LIMIT 1 FOR UPDATE`,
        [account.id],
      );
      const installment = due.rows[0];
      if (!installment) throw new RDRepositoryError("All scheduled instalments have already been collected.", 400);
      if (localDate(installment.due_date) > businessDate()) {
        throw new RDRepositoryError("This instalment is not due yet.", 400);
      }
      const collector = await client.query<{ name: string }>("SELECT name FROM users WHERE id = $1", [actorId]);
      const collectorRow = collector.rows[0];
      if (!collectorRow) throw new Error("Authenticated collector was not found.");
      const paymentResult = await client.query<{
        id: string;
        received_at: Date;
      }>(
        `INSERT INTO rd_payments
           (account_id, installment_id, amount, payment_method, reference,
            received_by, received_by_name, idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING id, received_at`,
        [
          account.id,
          installment.id,
          installment.amount,
          input.paymentMethod,
          input.reference?.trim() || null,
          actorId,
          collectorRow.name,
          input.idempotencyKey,
        ],
      );
      const recordedPayment = paymentResult.rows[0];
      if (!recordedPayment) throw new Error("RD collection insert did not return a payment.");
      await client.query(
        `UPDATE rd_installments
         SET collected_amount = amount, status = 'Collected', collected_at = NOW()
         WHERE id = $1`,
        [installment.id],
      );
      await client.query(
        `UPDATE rd_accounts
         SET paid_installments = paid_installments + 1,
             status = CASE
               WHEN paid_installments + 1 = tenure_periods THEN 'Matured'
               ELSE 'Active'
             END,
             updated_at = NOW()
         WHERE id = $1`,
        [account.id],
      );
      await client.query("COMMIT");
      const detail = await TermDepositRepository.getAccount(accountNumber);
      return {
        account: detail?.account ?? {},
        payment: {
          id: recordedPayment.id,
          date: recordedPayment.received_at.toISOString(),
          amount: money(installment.amount),
          paymentMethod: input.paymentMethod,
          reference: input.reference?.trim() || undefined,
          receivedBy: collectorRow.name,
        },
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  static async close(
    accountNumber: string,
    input: RDCloseInput,
    actorId: string,
  ): Promise<Record<string, unknown>> {
    if (!["Maturity", "Early"].includes(input.type)) {
      throw new RDRepositoryError("Invalid closure type.", 400);
    }
    if (!input.reference.trim() || input.reference.length > 200) {
      throw new RDRepositoryError("Payout reference is required and must not exceed 200 characters.", 400);
    }
    if (input.reason && input.reason.length > 2000) {
      throw new RDRepositoryError("Closure reason must not exceed 2000 characters.", 400);
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<{
        id: string;
        status: RDStatus;
        start_date: Date | string;
        maturity_date: Date | string;
        maturity_amount: string | number;
        installment_amount: string | number;
        annual_rate: string | number;
        frequency: RDFrequency;
        paid_installments: number;
        tenure_periods: number;
        lock_period: number;
        lock_period_frequency: RDFrequency;
      }>(
        `SELECT id, status, start_date, maturity_date, maturity_amount,
                installment_amount, annual_rate, frequency, paid_installments,
                tenure_periods, lock_period, lock_period_frequency
         FROM rd_accounts WHERE account_number = $1 FOR UPDATE`,
        [accountNumber],
      );
      const account = locked.rows[0];
      if (!account) throw new RDRepositoryError("RD account not found.", 404);
      if (account.status === "Closed" || account.status === "Draft") {
        throw new RDRepositoryError("This RD account cannot be closed.", 400);
      }
      const today = businessDate();
      let payoutAmount: number;
      if (input.type === "Maturity") {
        if (today < localDate(account.maturity_date) || account.paid_installments !== account.tenure_periods) {
          throw new RDRepositoryError("Maturity payout requires a matured account with all instalments collected.", 400);
        }
        payoutAmount = money(account.maturity_amount);
      } else {
        const lockEnd = addFrequencyPeriods(
          localDate(account.start_date),
          account.lock_period,
          account.lock_period_frequency,
        );
        if (today < lockEnd || today >= localDate(account.maturity_date)) {
          throw new RDRepositoryError("Early closure is available only after the lock period and before maturity.", 400);
        }
        const payments = await client.query<{ amount: string | number; received_at: Date }>(
          `SELECT amount, received_at FROM rd_payments
           WHERE account_id = $1 ORDER BY received_at`,
          [account.id],
        );
        if (!payments.rows.length) {
          throw new RDRepositoryError("No deposits have been collected for this account.", 400);
        }
        payoutAmount = calculateEarlyClosurePayout(
          payments.rows.map((payment) => ({
            amount: payment.amount,
            receivedAt: payment.received_at,
          })),
          Number(account.annual_rate),
          today,
        );
      }
      const closer = await client.query<{ name: string }>("SELECT name FROM users WHERE id = $1", [actorId]);
      if (!closer.rows[0]) throw new Error("Authenticated account closer was not found.");
      await client.query(
        `INSERT INTO rd_closures
           (account_id, closure_type, payout_amount, payout_reference, reason,
            closed_by, closed_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [account.id, input.type, payoutAmount, input.reference.trim(), input.reason?.trim() || null, actorId, closer.rows[0].name],
      );
      await client.query(
        `UPDATE rd_accounts
         SET status = 'Closed', payout_amount = $2, payout_reference = $3,
             closed_at = NOW(), closed_by = $4, closed_by_name = $5,
             closure_reason = $6, updated_at = NOW()
         WHERE id = $1`,
        [account.id, payoutAmount, input.reference.trim(), actorId, closer.rows[0].name, input.reason?.trim() || null],
      );
      await client.query("COMMIT");
      const detail = await TermDepositRepository.getAccount(accountNumber);
      if (!detail) throw new Error("Closed RD account could not be reloaded.");
      return detail.account;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private static async getClosure(accountId: string): Promise<Record<string, unknown> | null> {
    const result = await pool.query<{
      closure_type: "Maturity" | "Early";
      payout_amount: string | number;
      payout_reference: string;
      reason: string | null;
      closed_by_name: string;
      closed_at: Date;
    }>(
      `SELECT closure_type, payout_amount, payout_reference, reason, closed_by_name, closed_at
       FROM rd_closures WHERE account_id = $1`,
      [accountId],
    );
    const closure = result.rows[0];
    return closure ? {
      type: closure.closure_type,
      payoutAmount: money(closure.payout_amount),
      reference: closure.payout_reference,
      reason: closure.reason ?? "",
      closedBy: closure.closed_by_name,
      closedAt: closure.closed_at.toISOString(),
    } : null;
  }
}
