import { afterEach, describe, expect, it, vi } from "vitest";
import { ManualUpiPaymentRepository } from "../modules/personal-loan-management/manual-upi-payment.repository";
import { pool } from "../shared/database/pool";

describe("member UPI payment claims", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stores the selected installment with a custom partial payment", async () => {
    const memberId = "00000000-0000-4000-8000-000000000004";
    const savedClaim = {
      id: "00000000-0000-4000-8000-000000000014",
      account_id: "00000000-0000-4000-8000-000000000024",
      account_number: "PLA-2026-000001",
      member_id: memberId,
      member_name: "Test Member",
      member_number: "M-001",
      amount: "5.00",
      selected_installment_number: 2,
      utr: "ABCDEF123456",
      status: "Pending" as const,
      payer_upi_id: null,
      payer_name: null,
      member_note: null,
      created_at: new Date("2026-12-23T10:00:00.000Z"),
      reviewed_by_name: null,
      reviewed_at: null,
      rejection_reason: null,
    };
    const insertParameters: unknown[][] = [];
    const query = vi.fn(async (sql: string, parameters: unknown[] = []) => {
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("SELECT account.id, account.account_number")) {
        return {
          rows: [{ id: savedClaim.account_id, account_number: savedClaim.account_number }],
          rowCount: 1,
        };
      }
      if (sql.includes("FROM personal_loan_installments") && sql.includes("FOR UPDATE")) {
        return { rows: [{ installment_number: 2 }], rowCount: 1 };
      }
      if (sql.includes("SUM(amount - paid_amount)")) {
        return { rows: [{ due: "20.00" }], rowCount: 1 };
      }
      if (sql.includes("SELECT id FROM personal_loan_upi_payment_claims WHERE utr")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("INSERT INTO personal_loan_upi_payment_claims")) {
        insertParameters.push(parameters);
        return { rows: [{ id: savedClaim.id }], rowCount: 1 };
      }
      if (sql.includes("claim.selected_installment_number")) {
        return { rows: [savedClaim], rowCount: 1 };
      }
      throw new Error(`Unexpected UPI claim query: ${sql}`);
    });
    const client = { query, release: vi.fn() };
    vi.spyOn(pool, "connect").mockResolvedValue(client as never);

    const claim = await ManualUpiPaymentRepository.submit(memberId, {
      accountNumber: savedClaim.account_number,
      amount: 5,
      installmentNumber: 2,
      utr: savedClaim.utr,
    });

    expect(claim.amount).toBe(5);
    expect(claim.selectedInstallmentNumber).toBe(2);
    expect(insertParameters[0]?.[3]).toBe(2);
  });
});
