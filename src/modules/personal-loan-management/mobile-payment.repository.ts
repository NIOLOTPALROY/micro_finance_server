import type { PoolClient } from "pg";
import { pool } from "../../shared/database/pool";
import { assignedToAgent, cents, PersonalLoanAccountError, PersonalLoanAccountRepository } from "./personal-loan-account.repository";
import type { PersonalLoanRepaymentBody } from "./personal-loan-account.types";

export type MobilePaymentInput = PersonalLoanRepaymentBody & { requestKey: string };
export type MobilePaymentQuery = {
  status?: "Pending" | "Accepted" | "Rejected";
  page?: number;
  search?: string;
};

async function transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

const eligibleCollectors = `
  SELECT u.id, u.name, ep.employee_number AS "employeeNumber"
  FROM users u JOIN employee_profiles ep ON ep.employee_id = u.id
  WHERE u.role = 'employee' AND u.employee_status = 'active'
    AND EXISTS (SELECT 1 FROM employee_permissions p WHERE p.employee_id = u.id AND p.permission = 'personal_loans.read')
    AND EXISTS (SELECT 1 FROM employee_permissions p WHERE p.employee_id = u.id
                AND p.permission IN ('mobile_payments.submit','collections.record'))`;

export class MobilePaymentRepository {
  static async collectors() {
    const result = await pool.query(`${eligibleCollectors} ORDER BY u.name, ep.employee_number`);
    return result.rows;
  }

  static async assignCollector(accountNumber: string, collectorId: string | null) {
    const updated = await pool.query(
      `UPDATE personal_loan_accounts a SET collector_id = $2
       WHERE a.account_number = $1
         AND ($2::uuid IS NULL OR EXISTS (${eligibleCollectors} AND u.id = $2))
         AND EXISTS (SELECT 1 FROM personal_loan_installments i WHERE i.account_id = a.id AND i.paid_amount < i.amount)
       RETURNING collector_id AS "collectorId"`,
      [accountNumber, collectorId],
    );
    if (!updated.rows[0]) {
      throw new PersonalLoanAccountError("Select an active loan and an eligible mobile collector.", 409);
    }
    return updated.rows[0];
  }

  static async submit(accountNumber: string, input: MobilePaymentInput, agentId: string) {
    const amount = (cents(input.amount) / 100).toFixed(2);
    const reference = input.reference?.trim() || null;
    const notes = input.notes?.trim() || null;
    if (input.paymentMethod !== "Cash" && !reference) {
      throw new PersonalLoanAccountError("A transaction reference is required for non-cash payments.", 400);
    }
    return transaction(async client => {
      // Serialize pending amounts with other submissions and posted repayments for this loan.
      const account = await client.query<{ id: string }>(
        `SELECT pla.id FROM personal_loan_accounts pla
         JOIN personal_loan_applications pa ON pa.id = pla.application_id
         WHERE pla.account_number = $1 AND ${assignedToAgent("$2")}
         FOR UPDATE OF pla`, [accountNumber, agentId],
      );
      const accountId = account.rows[0]?.id;
      if (!accountId) throw new PersonalLoanAccountError("You are not assigned to this loan. Refresh your assigned loans.", 403);
      const values = [agentId, input.requestKey, accountId, amount, input.paymentMethod, reference, notes];
      const created = await client.query<{ id: string; status: string }>(
        `INSERT INTO mobile_emi_payments
           (agent_id, request_key, account_id, amount, payment_method, reference, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (agent_id, request_key) DO NOTHING RETURNING id, status`, values,
      );
      if (!created.rows[0]) {
        const prior = await client.query<{ id: string; status: string }>(
          `SELECT id, status FROM mobile_emi_payments
           WHERE agent_id = $1 AND request_key = $2 AND account_id = $3 AND amount = $4
             AND payment_method = $5 AND reference IS NOT DISTINCT FROM $6
             AND notes IS NOT DISTINCT FROM $7`, values,
        );
        if (prior.rows[0]) return prior.rows[0];
        throw new PersonalLoanAccountError("This submission key was already used for another payment.", 409);
      }
      const balance = await client.query<{ covered: boolean }>(
        `SELECT (SELECT SUM(amount) FROM mobile_emi_payments WHERE account_id = $1 AND status = 'Pending')
             <= (SELECT COALESCE(SUM(amount - paid_amount), 0) FROM personal_loan_installments
                 WHERE account_id = $1) AS covered`, [accountId],
      );
      if (!balance.rows[0]?.covered) {
        throw new PersonalLoanAccountError("Amount exceeds the outstanding balance after pending submissions. Check My submissions and refresh the loan.", 409);
      }
      return created.rows[0];
    });
  }

  static async list(query: MobilePaymentQuery, agentId?: string) {
    const page = query.page ?? 1;
    const limit = 20;
    const result = await pool.query(
      `SELECT m.id, m.amount::float8 AS amount, m.payment_method AS "paymentMethod",
              m.reference, m.notes, m.status, m.submitted_at AS "submittedAt",
              m.agent_id AS "agentId", agent.name AS "agentName", m.reviewed_at AS "reviewedAt",
              reviewer.name AS "reviewerName", m.rejection_reason AS "rejectionReason",
              m.repayment_id AS "repaymentId", a.account_number AS "accountNo",
              p.applicant_name AS "customerName", p.member_number AS "memberId", p.branch_name AS branch,
              (SELECT COALESCE(SUM(i.amount - i.paid_amount),0)::float8 FROM personal_loan_installments i
               WHERE i.account_id = a.id) AS due
       FROM mobile_emi_payments m
       JOIN personal_loan_accounts a ON a.id = m.account_id
       JOIN personal_loan_applications p ON p.id = a.application_id
       JOIN users agent ON agent.id = m.agent_id
       LEFT JOIN users reviewer ON reviewer.id = m.reviewed_by
       WHERE ($1::uuid IS NULL OR m.agent_id = $1)
         AND ($2::text IS NULL OR m.status = $2)
         AND ($3 = '' OR concat_ws(' ', a.account_number, p.applicant_name, p.member_number,
              agent.name, m.reference, m.id::text) ILIKE '%' || $3 || '%')
       ORDER BY m.submitted_at DESC, m.id LIMIT $4 OFFSET $5`,
      [agentId ?? null, query.status ?? null, query.search?.trim() ?? "", limit + 1, (page - 1) * limit],
    );
    return { data: result.rows.slice(0, limit), page, hasMore: result.rows.length > limit };
  }

  static async review(id: string, decision: "Accepted" | "Rejected", reviewerId: string, reason?: string) {
    if (decision === "Rejected" && !reason?.trim()) {
      throw new PersonalLoanAccountError("Enter a rejection reason.", 400);
    }
    return transaction(async client => {
      const request = await client.query<PersonalLoanRepaymentBody & {
        agentId: string; accountNo: string; status: string;
      }>(
        `SELECT m.status, m.agent_id AS "agentId", a.account_number AS "accountNo",
                m.amount::float8 AS amount, m.payment_method AS "paymentMethod", m.reference, m.notes
         FROM mobile_emi_payments m JOIN personal_loan_accounts a ON a.id = m.account_id
         WHERE m.id = $1 FOR UPDATE OF m`, [id],
      );
      const payment = request.rows[0];
      if (!payment) throw new PersonalLoanAccountError("Payment request not found.", 404);
      if (payment.agentId === reviewerId) throw new PersonalLoanAccountError("Another reviewer must decide your payment.", 403);
      if (payment.status !== "Pending") throw new PersonalLoanAccountError("This payment was already reviewed. Refresh the list.", 409);
      // The original agent receives collection credit. The reviewer is audited separately.
      const repaymentId = decision === "Accepted"
        ? await PersonalLoanAccountRepository.postRepayment(client, payment.accountNo, payment, payment.agentId)
        : null;
      await client.query(
        `UPDATE mobile_emi_payments SET status = $2, reviewed_by = $3, reviewed_at = NOW(),
                rejection_reason = $4, repayment_id = $5 WHERE id = $1`,
        [id, decision, reviewerId, decision === "Rejected" ? reason!.trim() : null, repaymentId],
      );
      return { id, status: decision, repaymentId };
    });
  }
}
