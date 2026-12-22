import { describe, expect, it, vi } from "vitest";
import { pool } from "../shared/database/pool";
import {
  allocateGroupRepayment,
  GroupLoanError,
  GroupLoanRepository,
  splitGroupRepayment,
} from "../modules/group-loan-management/group-loan.repository";

describe("group loan repayment accounting", () => {
  it("allocates a repayment across the earliest unpaid installments", () => {
    expect(allocateGroupRepayment([
      { installment_number: 1, amount: "1000.00", paid_amount: "900.00" },
      { installment_number: 2, amount: "1000.00", paid_amount: "0.00" },
    ], 50_000)).toEqual([
      { installmentNumber: 1, paidAmountCents: 100_000 },
      { installmentNumber: 2, paidAmountCents: 40_000 },
    ]);
  });

  it("rejects amounts above the remaining schedule balance", () => {
    expect(() => allocateGroupRepayment([
      { installment_number: 1, amount: "100.00", paid_amount: "25.00" },
    ], 7_501)).toThrow(GroupLoanError);
  });

  it("applies collected amounts to unpaid interest before principal", () => {
    expect(splitGroupRepayment({
      amount: "1000.00",
      paid_amount: "75.00",
      principal_amount: "900.00",
      interest_amount: "100.00",
      principal_paid: "0.00",
      interest_paid: "75.00",
    }, 5_000)).toEqual({
      principalPaidCents: 2_500,
      interestPaidCents: 2_500,
    });
  });

  it("does not fabricate principal or interest splits for legacy schedules", () => {
    expect(splitGroupRepayment({
      amount: "1000.00",
      paid_amount: "200.00",
      principal_amount: "0.00",
      interest_amount: "0.00",
      principal_paid: "0.00",
      interest_paid: "0.00",
    }, 10_000)).toEqual({
      principalPaidCents: 0,
      interestPaidCents: 0,
    });
  });

  it("does not allow approval before verification has passed", async () => {
    const client = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [], rowCount: null })
        .mockResolvedValueOnce({
          rows: [{ id: "application-id", status: "Pending Verification" }],
          rowCount: 1,
        })
        .mockResolvedValueOnce({ rows: [], rowCount: null }),
      release: vi.fn(),
    };
    const connect = vi.spyOn(pool, "connect").mockResolvedValue(client as never);

    try {
      await expect(GroupLoanRepository.transitionApplication(
        "GL-2025-000001",
        "decision",
        { decision: "accept" },
        "reviewer-id",
      )).rejects.toMatchObject({
        statusCode: 409,
        message: "Only applications that passed verification can be approved or rejected.",
      });
      expect(client.query).toHaveBeenLastCalledWith("ROLLBACK");
      expect(client.release).toHaveBeenCalledOnce();
    } finally {
      connect.mockRestore();
    }
  });
});
