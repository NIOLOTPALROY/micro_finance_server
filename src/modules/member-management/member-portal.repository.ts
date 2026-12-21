import { pool } from "../../shared/database/pool";
import { ManualUpiPaymentRepository } from "../personal-loan-management/manual-upi-payment.repository";

export interface MemberPortalData {
  profile: {
    memberNumber: string;
    name: string;
    mobileNumber: string;
    email: string | null;
    registrationStatus: string;
    registrationDate: string;
    branch: string;
  };
  applications: Array<{
    applicationNumber: string;
    status: string;
    requestedAmount: number;
    applicationDate: string;
    submittedAt: string | null;
  }>;
  loans: Array<{
    accountNumber: string;
    applicationNumber: string;
    loanDate: string;
    principal: number;
    payable: number;
    paid: number;
    outstanding: number;
    status: "Active" | "Closed";
    nextDueDate: string | null;
  }>;
  installments: Array<{
    accountNumber: string;
    installmentNumber: number;
    dueDate: string;
    amount: number;
    paidAmount: number;
    outstanding: number;
    status: string;
  }>;
  payments: Array<{
    accountNumber: string;
    date: string;
    amount: number;
    paymentMethod: string;
    reference: string | null;
  }>;
  upiPayments: Array<{
    id: string;
    accountNumber: string;
    memberId: string;
    memberName: string;
    memberNumber: string;
    amount: number;
    utr: string;
    status: "Pending" | "Verified" | "Rejected";
    payerUpiId: string | null;
    payerName: string | null;
    memberNote: string | null;
    submittedAt: string;
    reviewedByName: string | null;
    reviewedAt: string | null;
    rejectionReason: string | null;
  }>;
}

function asNumber(value: string | number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function dateOnly(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
}

export class MemberPortalRepository {
  static async getDashboard(memberId: string): Promise<MemberPortalData | null> {
    const profileResult = await pool.query<{
      member_number: string;
      name: string;
      mobile_number: string;
      contact_email: string | null;
      registration_status: string;
      registration_date: string | Date;
      branch_name: string;
    }>(
      `SELECT u.member_number, u.name, personal.mobile_number,
              personal.contact_email,
              COALESCE(u.registration_status, u.member_status, 'draft')
                AS registration_status,
              u.registration_date, COALESCE(branch.name, '') AS branch_name
       FROM users u
       JOIN member_personal_information personal ON personal.user_id = u.id
       LEFT JOIN branches branch ON branch.id = u.branch_id
       WHERE u.id = $1 AND u.role = 'member' AND u.member_number IS NOT NULL
         AND COALESCE(u.member_status, u.registration_status, '') <> 'inactive'`,
      [memberId],
    );
    const profile = profileResult.rows[0];
    if (!profile) return null;

    const upiPayments = await ManualUpiPaymentRepository.listForMember(memberId);

    const [applicationsResult, loansResult, installmentsResult, paymentsResult] =
      await Promise.all([
        pool.query<{
          application_number: string;
          status: string;
          requested_amount: string | number;
          application_date: string | Date;
          submitted_at: Date | null;
        }>(
          `SELECT application_number, status, requested_amount,
                  application_date, submitted_at
           FROM personal_loan_applications
           WHERE member_id = $1
           ORDER BY created_at DESC, application_number DESC`,
          [memberId],
        ),
        pool.query<{
          account_number: string;
          application_number: string;
          loan_date: string | Date;
          principal: string | number;
          payable: string | number;
          paid: string | number;
          outstanding: string | number;
          next_due_date: string | Date | null;
        }>(
          `SELECT account.account_number, application.application_number,
                  account.loan_date, account.amount AS principal, account.payable,
                  COALESCE((
                    SELECT SUM(repayment.amount)
                    FROM personal_loan_repayments repayment
                    WHERE repayment.account_id = account.id
                  ), 0) AS paid,
                  COALESCE((
                    SELECT SUM(installment.amount - installment.paid_amount)
                    FROM personal_loan_installments installment
                    WHERE installment.account_id = account.id
                  ), 0) AS outstanding,
                  (
                    SELECT MIN(installment.due_date)
                    FROM personal_loan_installments installment
                    WHERE installment.account_id = account.id
                      AND installment.paid_amount < installment.amount
                  ) AS next_due_date
           FROM personal_loan_accounts account
           JOIN personal_loan_applications application
             ON application.id = account.application_id
           WHERE application.member_id = $1
           ORDER BY account.loan_date DESC, account.account_number DESC`,
          [memberId],
        ),
        pool.query<{
          account_number: string;
          installment_number: number;
          due_date: string | Date;
          amount: string | number;
          paid_amount: string | number;
          status: string;
        }>(
          `SELECT account.account_number, installment.installment_number,
                  installment.due_date, installment.amount,
                  installment.paid_amount, installment.status
           FROM personal_loan_installments installment
           JOIN personal_loan_accounts account ON account.id = installment.account_id
           JOIN personal_loan_applications application ON application.id = account.application_id
           WHERE application.member_id = $1
           ORDER BY installment.due_date, account.account_number`,
          [memberId],
        ),
        pool.query<{
          account_number: string;
          created_at: Date;
          amount: string | number;
          payment_method: string;
          reference: string | null;
        }>(
          `SELECT account.account_number, repayment.created_at,
                  repayment.amount, repayment.payment_method, repayment.reference
           FROM personal_loan_repayments repayment
           JOIN personal_loan_accounts account ON account.id = repayment.account_id
           JOIN personal_loan_applications application ON application.id = account.application_id
           WHERE application.member_id = $1
           ORDER BY repayment.created_at DESC, repayment.id DESC
           LIMIT 100`,
          [memberId],
        ),
      ]);

    return {
      profile: {
        memberNumber: profile.member_number,
        name: profile.name,
        mobileNumber: profile.mobile_number,
        email: profile.contact_email,
        registrationStatus: profile.registration_status,
        registrationDate: dateOnly(profile.registration_date),
        branch: profile.branch_name,
      },
      applications: applicationsResult.rows.map((row) => ({
        applicationNumber: row.application_number,
        status: row.status,
        requestedAmount: asNumber(row.requested_amount),
        applicationDate: dateOnly(row.application_date),
        submittedAt: row.submitted_at?.toISOString() ?? null,
      })),
      loans: loansResult.rows.map((row) => {
        const outstanding = asNumber(row.outstanding);
        return {
          accountNumber: row.account_number,
          applicationNumber: row.application_number,
          loanDate: dateOnly(row.loan_date),
          principal: asNumber(row.principal),
          payable: asNumber(row.payable),
          paid: asNumber(row.paid),
          outstanding,
          status: outstanding <= 0 ? "Closed" : "Active",
          nextDueDate: row.next_due_date ? dateOnly(row.next_due_date) : null,
        };
      }),
      installments: installmentsResult.rows.map((row) => ({
        accountNumber: row.account_number,
        installmentNumber: row.installment_number,
        dueDate: dateOnly(row.due_date),
        amount: asNumber(row.amount),
        paidAmount: asNumber(row.paid_amount),
        outstanding: asNumber(Number(row.amount) - Number(row.paid_amount)),
        status: row.status,
      })),
      payments: paymentsResult.rows.map((row) => ({
        accountNumber: row.account_number,
        date: row.created_at.toISOString(),
        amount: asNumber(row.amount),
        paymentMethod: row.payment_method,
        reference: row.reference,
      })),
      upiPayments,
    };
  }
}
