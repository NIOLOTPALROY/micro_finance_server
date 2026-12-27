import type { FastifyBaseLogger } from "fastify";
import { Resend } from "resend";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startEmailNotificationWorker } from "../modules/email/email-notifications";
import { ManualUpiPaymentRepository } from "../modules/personal-loan-management/manual-upi-payment.repository";
import { PersonalLoanAccountRepository } from "../modules/personal-loan-management/personal-loan-account.repository";
import { pool } from "../shared/database/pool";

const repaymentId = "00000000-0000-4000-8000-000000000001";
const actorId = "00000000-0000-4000-8000-000000000002";
const claim = {
  id: "claim-1", account_id: "account-1", amount: "125.25", utr: "TEST123",
  created_at: new Date(), status: "Pending",
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("personal loan repayment receipts", () => {
  it.each(["Cash", "verified UPI"])("queues one receipt before committing a %s payment", async (mode) => {
    const query = vi.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes("FROM personal_loan_accounts")) return { rows: [{ id: claim.account_id }] };
      if (sql.includes("FROM personal_loan_upi_payment_claims")) return { rows: [claim] };
      if (sql.includes("SELECT name FROM users")) return { rows: [{ name: "Test staff" }] };
      if (sql.includes("FROM personal_loan_installments")) {
        return { rows: [1, 2].map(installment_number => ({ installment_number, amount: 100, paid_amount: 0 })) };
      }
      if (sql.includes("INSERT INTO personal_loan_repayments")) {
        expect(sql).toContain("RETURNING id");
        return { rows: [{ id: repaymentId }] };
      }
      return { rows: [] };
    });
    vi.spyOn(pool, "connect").mockResolvedValue({ query, release: vi.fn() } as never);
    if (mode === "Cash") {
      // The account reload happens separately, after the payment has committed.
      vi.spyOn(pool, "query").mockRejectedValueOnce(new Error("reload failed") as never);
      await expect(PersonalLoanAccountRepository.recordRepayment(
        "PLA-TEST", { amount: 125.25, paymentMethod: "Cash" }, actorId,
      )).rejects.toThrow("reload failed");
    } else {
      vi.spyOn(pool, "query").mockResolvedValueOnce({ rows: [{ ...claim, status: "Verified" }] } as never);
      await ManualUpiPaymentRepository.verify(claim.id, actorId);
    }

    const calls = query.mock.calls;
    expect(calls.filter(([sql]) => sql.includes("email_notification_outbox"))).toHaveLength(1);
    expect(calls.at(-2)).toEqual([expect.stringContaining("'repayment_received'"), [repaymentId]]);
    expect(calls.at(-1)).toEqual(["COMMIT"]);
  });

  it("rolls back without queueing a receipt if installment allocation fails", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM personal_loan_accounts")) return { rows: [{ id: claim.account_id }] };
      if (sql.includes("FROM personal_loan_installments")) {
        return { rows: [{ installment_number: 1, amount: 100, paid_amount: 80 }] };
      }
      return { rows: [] };
    });
    vi.spyOn(pool, "connect").mockResolvedValue({ query, release: vi.fn() } as never);
    await expect(PersonalLoanAccountRepository.recordRepayment(
      "PLA-TEST", { amount: 21, paymentMethod: "Cash" }, actorId,
    )).rejects.toThrow();
    expect(query.mock.calls.some(([sql]) => sql.includes("email_notification_outbox"))).toBe(false);
    expect(query.mock.calls.at(-1)).toEqual(["ROLLBACK"]);
  });

  it("does not queue a receipt for an already reviewed claim", async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes("FROM personal_loan_upi_payment_claims") ? [{ ...claim, status: "Verified" }] : [],
    }));
    vi.spyOn(pool, "connect").mockResolvedValue({ query, release: vi.fn() } as never);
    await expect(ManualUpiPaymentRepository.verify(claim.id, actorId)).rejects.toThrow("already reviewed");
    expect(query.mock.calls.some(([sql]) => sql.includes("email_notification_outbox"))).toBe(false);
    expect(query.mock.calls.at(-1)).toEqual(["ROLLBACK"]);
  });

  it.each(["sent", "pending", "failed"])("handles a receipt with delivery status %s", async (status) => {
    vi.stubEnv("RESEND_API_KEY", "test-only");
    vi.stubEnv("RESEND_FROM", "receipts@example.test");
    const post = vi.spyOn(Resend.prototype, "post").mockResolvedValue(
      (status === "pending" ? { error: { name: "temporary", message: "Retry" } } : { data: { id: "sent" } }) as never,
    );
    const client = {
      release: vi.fn(),
      query: vi.fn(async (sql: string) => ({
        rows: sql.includes("WITH eligible") ? [{
          id: "job", notification_type: "repayment_received", reference_id: repaymentId, attempt_count: 1,
        }] : [],
      })),
    };
    vi.spyOn(pool, "connect").mockResolvedValue(client as never);
    const query = vi.spyOn(pool, "query")
      .mockResolvedValueOnce({ rows: [] } as never)
      .mockResolvedValueOnce({ rows: [{
        email: status === "failed" ? null : "member@example.test",
        name: "Test <Member>", account_number: "PLA-TEST", amount: "125.25",
        repayment_id: repaymentId, payment_method: "UPI", paid_at: new Date("2026-01-01T19:00:00Z"),
      }] } as never)
      .mockResolvedValueOnce({ rowCount: 1 } as never);
    const logger = { info: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;
    const stop = startEmailNotificationWorker(logger);
    try {
      await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(3));
      const errorCode = { sent: null, pending: "temporary", failed: "RESEND_DELIVERY_FAILED" }[status];
      expect(query.mock.calls[2]?.[1]).toEqual([
        "job", status, 30, errorCode, status === "sent" ? null : expect.any(String),
      ]);
      if (status === "failed") {
        expect(post).not.toHaveBeenCalled();
      } else {
        expect(post).toHaveBeenCalledWith("/emails", expect.objectContaining({
          to: "member@example.test",
          html: expect.stringContaining("Test &lt;Member&gt;"),
          text: expect.stringMatching(/₹125\.25[\s\S]*PLA-TEST[\s\S]*2 Jan 2026[\s\S]*UPI/),
        }), { idempotencyKey: `repayment/${repaymentId}` });
      }
    } finally {
      stop();
    }
  });
});
