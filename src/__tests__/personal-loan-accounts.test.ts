import { createCipheriv } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { pool } from "../shared/database/pool";
import {
  allocateInstallmentPayment,
  buildInstallmentSchedule,
  PersonalLoanAccountError,
  PersonalLoanAccountRepository,
} from "../modules/personal-loan-management/personal-loan-account.repository";
import { PersonalLoanApplicationRepository } from "../modules/personal-loan-management/personal-loan-application.repository";

const actorId = "00000000-0000-4000-8000-000000000001";
const memberId = "00000000-0000-4000-8000-000000000003";
const encryptionKey = Buffer.from("33".repeat(32), "hex");
const encryptedApplication = () => {
  const nonce = Buffer.from("000102030405060708090a0b", "hex");
  const cipher = createCipheriv("aes-256-gcm", encryptionKey, nonce);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify({
      loanType: "Personal",
      memberRecordId: memberId,
      applicantName: "Test Member",
      memberId: "MEM-0001",
      mobileNumber: "9000000000",
      branch: "Central",
      requestedAmount: 10000,
      purpose: "Education",
      applicationDate: "2025-01-15",
      assignedEmployee: "Unassigned",
      member: { registrationDate: "2024-01-01", kycStatus: "Verified", address: "Test address" },
      loan: { product: "Micro Personal Loan", duration: 1, durationUnit: "Months", remarks: "" },
      interest: {
        method: "Flat",
        annualRate: 12,
        processingFee: 0,
        insuranceCharge: 0,
        otherCharges: 0,
        penaltyAmount: 0,
        estimatedInterest: 1200,
        estimatedTotalRepayment: 11200,
        estimatedInstalment: 11200,
      },
      repayment: {
        frequency: "Monthly",
        firstRepaymentDate: "2025-02-15",
        numberOfInstalments: 1,
        gracePeriod: "0 days",
        nonWorkingDayAdjustment: "No adjustment",
        roundingMethod: "Nearest rupee",
      },
      guarantor: {
        name: "",
        relationship: "",
        mobileNumber: "",
        address: "",
        identityVerificationStatus: "Pending",
      },
      documents: [],
    }), "utf8"),
    cipher.final(),
  ]);
  return {
    application_data_nonce: nonce,
    application_data_ciphertext: ciphertext,
    application_data_auth_tag: cipher.getAuthTag(),
  };
};
const applicationRow = (status: string, extra: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-000000000010",
  application_number: "PL-2025-000001",
  member_id: memberId,
  member_number: "MEM-0001",
  status,
  applicant_name: "Test Member",
  mobile_number: "9000000000",
  branch_name: "Central",
  requested_amount: "10000.00",
  application_date: "2025-01-15",
  ...encryptedApplication(),
  created_at: new Date("2025-01-15T12:00:00.000Z"),
  submitted_at: new Date("2025-01-15T12:00:00.000Z"),
  created_by_name: "Admin",
  activity: [],
  internal_notes: [],
  verification_status: "Verified",
  verification_officer: "Verifier",
  verification_result: "Verified",
  current_approval_level: "Pending Approval",
  assigned_approver: "Unassigned",
  application_decision: null,
  application_decision_by: null,
  application_decision_by_name: null,
  application_decision_at: null,
  application_decision_note: null,
  disbursement_decision: null,
  disbursement_decision_by: null,
  disbursement_decision_by_name: null,
  disbursement_decision_at: null,
  disbursement_decision_note: null,
  disbursement_proof_status: null,
  ...extra,
});

describe("personal loan account calculations", () => {
  it("allocates repayments against the oldest installment and preserves cents", () => {
    const allocations = allocateInstallmentPayment([
      { installment_number: 1, amount: "10.00", paid_amount: "2.00" },
      { installment_number: 2, amount: "10.00", paid_amount: "0.00" },
      { installment_number: 3, amount: "5.00", paid_amount: "0.00" },
    ], 1000);

    expect(allocations).toEqual([
      { installmentNumber: 1, paidAmountCents: 1000, status: "Paid" },
      { installmentNumber: 2, paidAmountCents: 200, status: "Partial" },
    ]);
  });

  it("allocates from the selected installment and carries extra into later installments", () => {
    const allocations = allocateInstallmentPayment([
      { installment_number: 1, amount: "10.00", paid_amount: "0.00" },
      { installment_number: 2, amount: "10.00", paid_amount: "2.00" },
      { installment_number: 3, amount: "10.00", paid_amount: "0.00" },
    ], 1500, 2);

    expect(allocations).toEqual([
      { installmentNumber: 2, paidAmountCents: 1000, status: "Paid" },
      { installmentNumber: 3, paidAmountCents: 700, status: "Partial" },
    ]);
  });

  it("rejects amounts larger than the selected and following installment balance", () => {
    expect(() => allocateInstallmentPayment([
      { installment_number: 1, amount: "10.00", paid_amount: "0.00" },
      { installment_number: 2, amount: "10.00", paid_amount: "0.00" },
      { installment_number: 3, amount: "10.00", paid_amount: "0.00" },
    ], 2001, 2)).toThrowError(PersonalLoanAccountError);
  });

  it("rejects repayments above the installment balance", () => {
    expect(() => allocateInstallmentPayment([
      { installment_number: 1, amount: "10.00", paid_amount: "2.00" },
      { installment_number: 2, amount: "10.00", paid_amount: "0.00" },
    ], 1801)).toThrowError(PersonalLoanAccountError);
  });

  it("builds a schedule whose installment cents add exactly to payable", () => {
    const schedule = buildInstallmentSchedule("2025-01-31", "Monthly", undefined, 3, 10000, 3333, "No adjustment");
    expect(schedule).toEqual([
      { installmentNumber: 1, dueDate: "2025-01-31", amountCents: 3333 },
      { installmentNumber: 2, dueDate: "2025-02-28", amountCents: 3333 },
      { installmentNumber: 3, dueDate: "2025-03-31", amountCents: 3334 },
    ]);
    expect(schedule.reduce((sum, installment) => sum + installment.amountCents, 0)).toBe(10000);
  });

  it("applies the approved non-working-day adjustment to installment dates", () => {
    const schedule = buildInstallmentSchedule("2025-02-01", "Daily", undefined, 1, 10000, 10000, "Next working day");
    expect(schedule[0]?.dueDate).toBe("2025-02-03");
  });
});

describe("personal loan application transition gating", () => {
  it("does not allow verification before an application is pending verification", async () => {
    const client = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [], rowCount: null })
        .mockResolvedValueOnce({ rows: [{ status: "Draft" }], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: null }),
      release: vi.fn(),
    };
    const connect = vi.spyOn(pool, "connect").mockResolvedValue(client as never);

    try {
      await expect(PersonalLoanApplicationRepository.transition(
        "PL-2025-000001",
        "verify",
        { decision: "pass" },
        "00000000-0000-4000-8000-000000000001",
      )).rejects.toMatchObject({ statusCode: 409 });
      expect(client.query).toHaveBeenLastCalledWith("ROLLBACK");
      expect(client.query).toHaveBeenCalledTimes(3);
    } finally {
      connect.mockRestore();
    }
  });

  it.each([
    { decision: "accept" as const, initialStatus: "Pending Verification", resultStatus: "Pending Disbursement", auditDecision: "Accepted" },
    { decision: "reject" as const, initialStatus: "Pending Approval", resultStatus: "Rejected", auditDecision: "Rejected" },
  ])("persists application $auditDecision decisions and actor audit", async ({
    decision,
    initialStatus,
    resultStatus,
    auditDecision,
  }) => {
    const now = new Date("2025-01-16T12:00:00.000Z");
    const row = applicationRow(initialStatus);
    const updatedRow = applicationRow(resultStatus, {
      ...(initialStatus === "Pending Verification" ? {
        verification_status: decision === "accept" ? "Verified" : "Issues found",
        verification_officer: "Reviewer",
        verification_result: decision === "accept" ? "Accepted" : "Rejected",
      } : {}),
      application_decision: auditDecision,
      application_decision_by: actorId,
      application_decision_by_name: "Reviewer",
      application_decision_at: now,
      application_decision_note: decision === "reject" ? "Insufficient eligibility" : null,
    });
    const client = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [], rowCount: null })
        .mockResolvedValueOnce({ rows: [row], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [updatedRow], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: null }),
      release: vi.fn(),
    };
    const connect = vi.spyOn(pool, "connect").mockResolvedValue(client as never);
    const findActor = vi.spyOn(pool, "query").mockResolvedValue({
      rows: [{ name: "Reviewer" }],
      rowCount: 1,
    } as never);
    const previousKey = process.env.MEMBER_DATA_ENCRYPTION_KEY;
    process.env.MEMBER_DATA_ENCRYPTION_KEY = encryptionKey.toString("hex");

    try {
      const application = await PersonalLoanApplicationRepository.transition(
        "PL-2025-000001",
        "decision",
        {
          decision,
          ...(decision === "reject" ? { note: "Insufficient eligibility" } : {}),
        },
        actorId,
      );

      expect(application.status).toBe(resultStatus);
      expect(application.applicationDecision).toBe(auditDecision);
      expect(application.applicationDecisionByName).toBe("Reviewer");
      expect(application.applicationDecisionAt).toBe(now.toISOString());
      expect(application.applicationDecisionNote).toBe(
        decision === "reject" ? "Insufficient eligibility" : null,
      );
      if (initialStatus === "Pending Verification") {
        expect(application.verificationStatus).toBe(
          decision === "accept" ? "Verified" : "Issues found",
        );
        expect(application.verificationOfficer).toBe("Reviewer");
        expect(application.verificationResult).toBe(
          decision === "accept" ? "Accepted" : "Rejected",
        );
      }
      expect(client.query).toHaveBeenNthCalledWith(
        3,
        expect.stringContaining("application_decision_by = CASE"),
        expect.arrayContaining([actorId]),
      );
      expect(findActor).toHaveBeenCalledWith(
        "SELECT name FROM users WHERE id = $1",
        [actorId],
      );
    } finally {
      connect.mockRestore();
      findActor.mockRestore();
      if (previousKey === undefined) delete process.env.MEMBER_DATA_ENCRYPTION_KEY;
      else process.env.MEMBER_DATA_ENCRYPTION_KEY = previousKey;
    }
  });

  it("requires a nonblank application rejection note before opening a transaction", async () => {
    const connect = vi.spyOn(pool, "connect");
    await expect(PersonalLoanApplicationRepository.transition(
      "PL-2025-000001",
      "decision",
      { decision: "reject", note: "  " },
      actorId,
    )).rejects.toMatchObject({ statusCode: 409 });
    expect(connect).not.toHaveBeenCalled();
    connect.mockRestore();
  });

  it("rejects disbursement only from Pending Disbursement and persists its audit", async () => {
    const now = new Date("2025-01-17T12:00:00.000Z");
    const row = applicationRow("Pending Disbursement");
    const updatedRow = applicationRow("Disbursement Rejected", {
      activity: [{
        action: "Disbursement rejected",
        actor: "Reviewer",
        date: now.toISOString(),
      }],
      disbursement_decision: "Rejected",
      disbursement_decision_by: actorId,
      disbursement_decision_by_name: "Reviewer",
      disbursement_decision_at: now,
      disbursement_decision_note: "Funding unavailable",
    });
    const client = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [], rowCount: null })
        .mockResolvedValueOnce({ rows: [row], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [updatedRow], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: null }),
      release: vi.fn(),
    };
    const connect = vi.spyOn(pool, "connect").mockResolvedValue(client as never);
    const findActor = vi.spyOn(pool, "query").mockResolvedValue({
      rows: [{ name: "Reviewer" }],
      rowCount: 1,
    } as never);
    const previousKey = process.env.MEMBER_DATA_ENCRYPTION_KEY;
    process.env.MEMBER_DATA_ENCRYPTION_KEY = encryptionKey.toString("hex");

    try {
      const application = await PersonalLoanApplicationRepository.rejectDisbursement(
        "PL-2025-000001",
        "  Funding unavailable  ",
        actorId,
      );

      expect(application.status).toBe("Disbursement Rejected");
      expect(application.disbursementDecision).toBe("Rejected");
      expect(application.disbursementDecisionByName).toBe("Reviewer");
      expect(application.disbursementDecisionAt).toBe(now.toISOString());
      expect(application.disbursementDecisionNote).toBe("Funding unavailable");
      expect(client.query).toHaveBeenNthCalledWith(
        3,
        expect.stringContaining("disbursement_decision = 'Rejected'"),
        expect.arrayContaining(["Funding unavailable", actorId]),
      );
      expect(application.activity.at(-1)).toMatchObject({
        action: "Disbursement rejected",
        actor: "Reviewer",
      });
    } finally {
      connect.mockRestore();
      findActor.mockRestore();
      if (previousKey === undefined) delete process.env.MEMBER_DATA_ENCRYPTION_KEY;
      else process.env.MEMBER_DATA_ENCRYPTION_KEY = previousKey;
    }
  });

  it("gates disbursement on Pending Disbursement", async () => {
    const client = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [], rowCount: null })
        .mockResolvedValueOnce({ rows: [applicationRow("Pending Approval")], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: null }),
      release: vi.fn(),
    };
    const connect = vi.spyOn(pool, "connect").mockResolvedValue(client as never);
    try {
      await expect(PersonalLoanAccountRepository.createFromApprovedApplication(
        "PL-2025-000001",
        {},
        actorId,
      )).rejects.toMatchObject({ statusCode: 409 });
      expect(client.query).toHaveBeenLastCalledWith("ROLLBACK");
    } finally {
      connect.mockRestore();
    }
  });

  it("records the second approval atomically with the new account", async () => {
    const row = applicationRow("Pending Disbursement");
    const accountId = "00000000-0000-4000-8000-000000000020";
    const client = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [], rowCount: null })
        .mockResolvedValueOnce({ rows: [row], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ id: "proof-1" }], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ id: accountId, account_number: "PLA-2025-000001" }], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ name: "Reviewer" }], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: null }),
      release: vi.fn(),
    };
    const connect = vi.spyOn(pool, "connect").mockResolvedValue(client as never);
    const accountRecord = {
      id: accountId,
      account_number: "PLA-2025-000001",
      application_record_id: row.id,
      application_number: row.application_number,
      member_id: memberId,
      member_number: "MEM-0001",
      applicant_name: "Test Member",
      mobile_number: "9000000000",
      branch_name: "Central",
      loan_date: "2025-01-15",
      amount: "10000.00",
      interest: "1200.00",
      payable: "11200.00",
      payment: "0.00",
      due: "11200.00",
      ...encryptedApplication(),
    };
    const accountQueries = vi.spyOn(pool, "query")
      .mockResolvedValueOnce({ rows: [accountRecord], rowCount: 1 } as never)
      .mockResolvedValueOnce({
        rows: [{
          installment_number: 1,
          due_date: "2025-02-15",
          amount: "11200.00",
          paid_amount: "0.00",
          status: "Pending",
        }],
        rowCount: 1,
      } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as never);
    const previousKey = process.env.MEMBER_DATA_ENCRYPTION_KEY;
    process.env.MEMBER_DATA_ENCRYPTION_KEY = encryptionKey.toString("hex");

    try {
      const account = await PersonalLoanAccountRepository.createFromApprovedApplication(
        "PL-2025-000001",
        { disbursementDate: "2025-01-15" },
        actorId,
      );
      const update = client.query.mock.calls[6];
      expect(account.id).toBe("PLA-2025-000001");
      expect(update?.[0]).toContain("disbursement_decision = 'Approved'");
      expect(update?.[0]).toContain("disbursement_decision_by = $3");
      expect(update?.[1]).toEqual(expect.arrayContaining([actorId, "Reviewer"]));
      expect(client.query.mock.calls[7]?.[0]).toContain("INSERT INTO email_notification_outbox");
      expect(client.query.mock.calls[8]?.[0]).toBe("COMMIT");
    } finally {
      connect.mockRestore();
      accountQueries.mockRestore();
      if (previousKey === undefined) delete process.env.MEMBER_DATA_ENCRYPTION_KEY;
      else process.env.MEMBER_DATA_ENCRYPTION_KEY = previousKey;
    }
  });

  it("blocks disbursement approval when there is no completed proof image", async () => {
    const client = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [], rowCount: null })
        .mockResolvedValueOnce({ rows: [applicationRow("Pending Disbursement")], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({ rows: [], rowCount: null }),
      release: vi.fn(),
    };
    const connect = vi.spyOn(pool, "connect").mockResolvedValue(client as never);

    try {
      await expect(PersonalLoanAccountRepository.createFromApprovedApplication(
        "PL-2025-000001",
        {},
        actorId,
      )).rejects.toMatchObject({
        statusCode: 409,
        message: "A completed disbursement proof image is required before approval",
      });
      expect(client.query).toHaveBeenLastCalledWith("ROLLBACK");
      expect(client.query.mock.calls.some(([sql]) =>
        typeof sql === "string" && sql.includes("INSERT INTO personal_loan_accounts"),
      )).toBe(false);
    } finally {
      connect.mockRestore();
    }
  });
});
