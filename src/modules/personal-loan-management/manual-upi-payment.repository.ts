import type { QueryResultRow } from "pg";
import { enqueueRepaymentReceived } from "../email/email-notifications";
import { pool } from "../../shared/database/pool";
import { allocateInstallmentPayment } from "./personal-loan-account.repository";

export type ManualUpiClaimStatus = "Pending" | "Verified" | "Rejected";

export interface ManualUpiClaim {
  id: string;
  accountNumber: string;
  memberId: string;
  memberName: string;
  memberNumber: string;
  amount: number;
  selectedInstallmentNumber: number | null;
  utr: string;
  status: ManualUpiClaimStatus;
  payerUpiId: string | null;
  payerName: string | null;
  memberNote: string | null;
  submittedAt: string;
  reviewedByName: string | null;
  reviewedAt: string | null;
  rejectionReason: string | null;
}

interface ClaimRow extends QueryResultRow {
  id: string;
  account_id: string;
  account_number: string;
  member_id: string;
  member_name: string;
  member_number: string;
  amount: string | number;
  selected_installment_number: number | null;
  utr: string;
  status: ManualUpiClaimStatus;
  payer_upi_id: string | null;
  payer_name: string | null;
  member_note: string | null;
  created_at: Date;
  reviewed_by_name: string | null;
  reviewed_at: Date | null;
  rejection_reason: string | null;
}

export class ManualUpiPaymentError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "ManualUpiPaymentError";
  }
}

function normalizeUtr(value: string): string {
  return value.trim().toUpperCase();
}

function cents(value: number): number {
  const rounded = Math.round((value + Number.EPSILON) * 100);
  if (!Number.isFinite(value) || value <= 0 || !Number.isSafeInteger(rounded)) {
    throw new ManualUpiPaymentError("Enter a valid positive payment amount.", 400);
  }
  return rounded;
}

function toClaim(row: ClaimRow): ManualUpiClaim {
  return {
    id: row.id,
    accountNumber: row.account_number,
    memberId: row.member_id,
    memberName: row.member_name,
    memberNumber: row.member_number,
    amount: Number(row.amount),
    selectedInstallmentNumber: row.selected_installment_number,
    utr: row.utr,
    status: row.status,
    payerUpiId: row.payer_upi_id,
    payerName: row.payer_name,
    memberNote: row.member_note,
    submittedAt: row.created_at.toISOString(),
    reviewedByName: row.reviewed_by_name,
    reviewedAt: row.reviewed_at?.toISOString() ?? null,
    rejectionReason: row.rejection_reason,
  };
}

const claimSelect = `
  SELECT claim.id, claim.account_id, account.account_number, claim.member_id,
         COALESCE(member.name, '') AS member_name,
         COALESCE(member.member_number, '') AS member_number,
         claim.amount, claim.selected_installment_number, claim.utr,
         claim.status, claim.payer_upi_id,
         claim.payer_name, claim.member_note, claim.created_at,
         claim.reviewed_by_name, claim.reviewed_at, claim.rejection_reason
  FROM personal_loan_upi_payment_claims claim
  JOIN personal_loan_accounts account ON account.id = claim.account_id
  JOIN users member ON member.id = claim.member_id`;

export class ManualUpiPaymentRepository {
  static async submit(
    memberId: string,
    input: {
      accountNumber: string;
      amount: number;
      installmentNumber?: number;
      utr: string;
      payerUpiId?: string;
      payerName?: string;
      memberNote?: string;
    },
  ): Promise<ManualUpiClaim> {
    const utr = normalizeUtr(input.utr);
    if (!/^[A-Z0-9]{6,200}$/.test(utr)) {
      throw new ManualUpiPaymentError(
        "Enter a valid UTR/transaction reference (6 to 200 characters).",
        400,
      );
    }
    const paymentCents = cents(input.amount);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const account = await client.query<{
        id: string;
        account_number: string;
      }>(
        `SELECT account.id, account.account_number
         FROM personal_loan_accounts account
         JOIN personal_loan_applications application
           ON application.id = account.application_id
         WHERE account.account_number = $1
           AND application.member_id = $2
         FOR UPDATE OF account`,
        [input.accountNumber, memberId],
      );
      if (!account.rows[0]) {
        throw new ManualUpiPaymentError("Loan account not found.", 404);
      }

      if (
        input.installmentNumber !== undefined &&
        (!Number.isSafeInteger(input.installmentNumber) || input.installmentNumber <= 0)
      ) {
        throw new ManualUpiPaymentError("Choose a valid installment.", 400);
      }
      const selectedInstallmentNumber = input.installmentNumber ?? (
        await client.query<{ installment_number: number }>(
          `SELECT installment_number
           FROM personal_loan_installments
           WHERE account_id = $1 AND paid_amount < amount
           ORDER BY installment_number
           LIMIT 1`,
          [account.rows[0].id],
        )
      ).rows[0]?.installment_number;
      if (selectedInstallmentNumber === undefined) {
        throw new ManualUpiPaymentError("There are no unpaid installments for this loan.", 400);
      }
      const selectedInstallment = await client.query(
        `SELECT installment_number
         FROM personal_loan_installments
         WHERE account_id = $1
           AND installment_number = $2
           AND paid_amount < amount
         FOR UPDATE`,
        [account.rows[0].id, selectedInstallmentNumber],
      );
      if (!selectedInstallment.rows[0]) {
        throw new ManualUpiPaymentError("The selected installment is already paid or unavailable.", 400);
      }

      const due = await client.query<{ due: string | number }>(
        `SELECT COALESCE(SUM(amount - paid_amount), 0) AS due
         FROM personal_loan_installments
         WHERE account_id = $1
           AND installment_number >= $2
           AND paid_amount < amount`,
        [account.rows[0].id, selectedInstallmentNumber],
      );
      const availableCents = Math.round(
        (Number(due.rows[0]?.due ?? 0) + Number.EPSILON) * 100,
      );
      if (paymentCents > availableCents) {
        throw new ManualUpiPaymentError(
          "Payment amount exceeds the outstanding balance from the selected installment onward.",
          400,
        );
      }

      const duplicate = await client.query<{ id: string }>(
        "SELECT id FROM personal_loan_upi_payment_claims WHERE utr = $1 LIMIT 1",
        [utr],
      );
      if (duplicate.rows[0]) {
        throw new ManualUpiPaymentError(
          "This UTR/transaction reference has already been submitted.",
          409,
        );
      }

      const insert = await client.query<{ id: string }>(
        `INSERT INTO personal_loan_upi_payment_claims
           (account_id, member_id, amount, selected_installment_number,
            utr, payer_upi_id, payer_name, member_note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          account.rows[0].id,
          memberId,
          (paymentCents / 100).toFixed(2),
          selectedInstallmentNumber,
          utr,
          input.payerUpiId?.trim() || null,
          input.payerName?.trim() || null,
          input.memberNote?.trim() || null,
        ],
      );
      const claimId = insert.rows[0]?.id;
      if (!claimId) throw new Error("UPI payment claim insert failed.");
      const saved = await client.query<ClaimRow>(
        `${claimSelect} WHERE claim.id = $1`,
        [claimId],
      );
      await client.query("COMMIT");
      return toClaim(saved.rows[0]!);
    } catch (error) {
      await client.query("ROLLBACK");
      if (error instanceof ManualUpiPaymentError) throw error;
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: string }).code === "23505"
      ) {
        throw new ManualUpiPaymentError(
          "This UTR/transaction reference has already been submitted.",
          409,
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }

  static async listForMember(memberId: string): Promise<ManualUpiClaim[]> {
    const result = await pool.query<ClaimRow>(
      `${claimSelect} WHERE claim.member_id = $1
       ORDER BY claim.created_at DESC`,
      [memberId],
    );
    return result.rows.map(toClaim);
  }

  static async listPending(limit = 200): Promise<ManualUpiClaim[]> {
    const result = await pool.query<ClaimRow>(
      `${claimSelect} WHERE claim.status = 'Pending'
       ORDER BY claim.created_at ASC
       LIMIT $1`,
      [limit],
    );
    return result.rows.map(toClaim);
  }

  static async verify(
    claimId: string,
    reviewerId: string,
  ): Promise<ManualUpiClaim> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const claim = await client.query<ClaimRow>(
        `${claimSelect}
         WHERE claim.id = $1
         FOR UPDATE OF claim`,
        [claimId],
      );
      const row = claim.rows[0];
      if (!row) throw new ManualUpiPaymentError("UPI payment claim not found.", 404);
      if (row.status !== "Pending") {
        throw new ManualUpiPaymentError("This payment claim was already reviewed.", 409);
      }

      const reviewer = await client.query<{ name: string }>(
        "SELECT name FROM users WHERE id = $1",
        [reviewerId],
      );
      const reviewerName = reviewer.rows[0]?.name;
      if (!reviewerName) throw new ManualUpiPaymentError("Reviewer could not be found.", 404);

      const installments = await client.query<{
        installment_number: number;
        amount: string | number;
        paid_amount: string | number;
      }>(
        `SELECT installment_number, due_date, amount, paid_amount, status
         FROM personal_loan_installments
         WHERE account_id = $1
         ORDER BY installment_number
         FOR UPDATE`,
        [row.account_id],
      );
      const allocations = allocateInstallmentPayment(
        installments.rows,
        cents(Number(row.amount)),
        row.selected_installment_number ?? undefined,
      );

      const repayment = await client.query<{ id: string }>(
        `INSERT INTO personal_loan_repayments
           (account_id, amount, payment_method, reference, notes, received_by, received_by_name)
         VALUES ($1, $2, 'UPI', $3, 'Verified manual UPI payment claim', $4, $5)
         RETURNING id`,
        [
          row.account_id,
          Number(row.amount).toFixed(2),
          row.utr,
          reviewerId,
          reviewerName,
        ],
      );
      for (const allocation of allocations) {
        await client.query(
          `UPDATE personal_loan_installments
           SET paid_amount = $3, status = $4
           WHERE account_id = $1 AND installment_number = $2`,
          [
            row.account_id,
            allocation.installmentNumber,
            (allocation.paidAmountCents / 100).toFixed(2),
            allocation.status,
          ],
        );
      }
      await client.query(
        `UPDATE personal_loan_upi_payment_claims
         SET status = 'Verified', reviewed_by = $2, reviewed_by_name = $3,
             reviewed_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [claimId, reviewerId, reviewerName],
      );
      await enqueueRepaymentReceived(client, repayment.rows[0]!.id);
      await client.query("COMMIT");
      const saved = await pool.query<ClaimRow>(
        `${claimSelect} WHERE claim.id = $1`,
        [claimId],
      );
      return toClaim(saved.rows[0]!);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  static async reject(
    claimId: string,
    reviewerId: string,
    reason: string,
  ): Promise<ManualUpiClaim> {
    if (!reason.trim()) {
      throw new ManualUpiPaymentError("Rejection reason is required.", 400);
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const claim = await client.query<ClaimRow>(
        `${claimSelect} WHERE claim.id = $1 FOR UPDATE OF claim`,
        [claimId],
      );
      if (!claim.rows[0]) throw new ManualUpiPaymentError("UPI payment claim not found.", 404);
      if (claim.rows[0].status !== "Pending") {
        throw new ManualUpiPaymentError("This payment claim was already reviewed.", 409);
      }
      const reviewer = await client.query<{ name: string }>(
        "SELECT name FROM users WHERE id = $1",
        [reviewerId],
      );
      const reviewerName = reviewer.rows[0]?.name;
      if (!reviewerName) throw new ManualUpiPaymentError("Reviewer could not be found.", 404);
      await client.query(
        `UPDATE personal_loan_upi_payment_claims
         SET status = 'Rejected', reviewed_by = $2, reviewed_by_name = $3,
             reviewed_at = NOW(), rejection_reason = $4, updated_at = NOW()
         WHERE id = $1`,
        [claimId, reviewerId, reviewerName, reason.trim()],
      );
      await client.query("COMMIT");
      const saved = await pool.query<ClaimRow>(
        `${claimSelect} WHERE claim.id = $1`,
        [claimId],
      );
      return toClaim(saved.rows[0]!);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
