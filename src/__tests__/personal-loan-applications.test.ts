import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";
import { pool } from "../shared/database/pool";
import { PersonalLoanApplicationRepository } from "../modules/personal-loan-management/personal-loan-application.repository";
import type {
  PersonalLoanApplication,
  PersonalLoanApplicationDraft,
} from "../modules/personal-loan-management/personal-loan-application.types";

const draft: PersonalLoanApplicationDraft = {
  loanType: "Personal",
  memberRecordId: "00000000-0000-4000-8000-000000000003",
  applicantName: "Test Member",
  memberId: "MEM-0001",
  mobileNumber: "9000000000",
  branch: "Central",
  requestedAmount: 10000,
  purpose: "Education",
  applicationDate: "2025-01-15",
  assignedEmployee: "Unassigned",
  member: {
    registrationDate: "2024-01-01",
    kycStatus: "Verified",
    address: "Test address",
  },
  loan: {
    product: "Micro Personal Loan",
    duration: 12,
    durationUnit: "Months",
    remarks: "",
  },
  interest: {
    method: "Flat",
    annualRate: 12,
    processingFee: 0,
    insuranceCharge: 0,
    otherCharges: 0,
    penaltyAmount: 0,
    estimatedInterest: 1200,
    estimatedTotalRepayment: 11200,
    estimatedInstalment: 933.34,
  },
  repayment: {
    frequency: "Monthly",
    firstRepaymentDate: "2025-02-15",
    numberOfInstalments: 12,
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
};

const savedApplication: PersonalLoanApplication = {
  ...draft,
  id: "PL-2025-000001",
  status: "Draft",
  submittedAt: "2025-01-15T12:00:00.000Z",
  verificationStatus: "Pending",
  verificationOfficer: "Unassigned",
  verificationResult: "Not reviewed",
  currentApprovalLevel: "Not started",
  assignedApprover: "Unassigned",
  internalNotes: [],
  activity: [{
    action: "Draft saved",
    actor: "Admin",
    date: "2025-01-15T12:00:00.000Z",
  }],
};

describe("Personal loan application API", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    app.post("/__tests__/admin-session", async (req, reply) => {
      req.session.userId = "00000000-0000-4000-8000-000000000001";
      req.session.role = "admin";
      return reply.send({ message: "Test session created" });
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("documents all personal-loan endpoints and their request and response schemas", async () => {
    const paths = app.swagger().paths;
    const officers = paths?.["/api/personal-loan-officers"]?.get;
    const list = paths?.["/api/personal-loan-applications"]?.get;
    const create = paths?.["/api/personal-loan-applications"]?.post;
    const update = paths?.["/api/personal-loan-applications/{id}"]?.patch;

    expect(officers?.summary).toContain("loan officers");
    expect(JSON.stringify(officers?.responses)).toContain("employees");
    expect(list?.summary).toBe("List personal loan applications");
    expect(JSON.stringify(list?.responses)).toContain("verificationStatus");
    expect(create?.summary).toBe("Create a personal loan application");
    expect(JSON.stringify(create)).toContain("memberRecordId");
    expect(JSON.stringify(create?.responses)).toContain("201");
    expect(update?.summary).toBe("Update a personal loan draft");
    expect(JSON.stringify(update?.parameters)).toContain("^PL-[0-9]{4}-[0-9]{6,}$");
    expect(JSON.stringify(update?.responses)).toContain("404");
  });

  it("requires authentication and validates the application body", async () => {
    const unauthenticated = await request(app.server)
      .get("/api/personal-loan-applications");
    expect(unauthenticated.status).toBe(401);

    const session = await request(app.server)
      .post("/__tests__/admin-session")
      .send();
    const cookie = session.headers["set-cookie"];
    const headers = {
      Cookie: Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""),
    };
    const invalid = await request(app.server)
      .post("/api/personal-loan-applications")
      .set(headers)
      .send({ application: { ...draft, requestedAmount: -1 }, status: "Draft" });

    expect(invalid.status).toBe(400);
  });

  it("lists only active employees for the loan officer dropdown", async () => {
    const query = vi.spyOn(pool, "query").mockResolvedValue({
      rows: [{ id: "00000000-0000-4000-8000-000000000004", name: "Loan Officer" }],
      rowCount: 1,
    } as never);
    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const cookie = session.headers["set-cookie"];
      const headers = {
        Cookie: Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""),
      };

      const response = await request(app.server)
        .get("/api/personal-loan-officers")
        .set(headers);

      expect(response.status).toBe(200);
      expect(response.body.employees).toEqual([
        { id: "00000000-0000-4000-8000-000000000004", name: "Loan Officer" },
      ]);
      expect(query).toHaveBeenCalledWith(
        expect.stringContaining("employee_status = 'active'"),
      );
    } finally {
      query.mockRestore();
    }
  });

  it("creates and lists a saved application through the authenticated API", async () => {
    const create = vi
      .spyOn(PersonalLoanApplicationRepository, "create")
      .mockResolvedValue(savedApplication);
    const findAll = vi
      .spyOn(PersonalLoanApplicationRepository, "findAll")
      .mockResolvedValue([savedApplication]);

    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const cookie = session.headers["set-cookie"];
      const headers = {
        Cookie: Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""),
      };

      const created = await request(app.server)
        .post("/api/personal-loan-applications")
        .set(headers)
        .send({ application: draft, status: "Draft" });
      expect(created.status).toBe(201);
      expect(created.body.application.id).toBe("PL-2025-000001");
      expect(create).toHaveBeenCalledWith(
        { application: draft, status: "Draft" },
        "00000000-0000-4000-8000-000000000001",
      );

      const listed = await request(app.server)
        .get("/api/personal-loan-applications")
        .set(headers);
      expect(listed.status).toBe(200);
      expect(listed.body.data).toHaveLength(1);
      expect(listed.body.data[0].status).toBe("Draft");
      expect(findAll).toHaveBeenCalledOnce();
    } finally {
      create.mockRestore();
      findAll.mockRestore();
    }
  });

  it("allows an application creator to update and submit their draft", async () => {
    const submittedApplication: PersonalLoanApplication = {
      ...savedApplication,
      status: "Pending Verification",
    };
    const updateDraft = vi
      .spyOn(PersonalLoanApplicationRepository, "updateDraft")
      .mockResolvedValue(submittedApplication);

    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const cookie = session.headers["set-cookie"];
      const headers = {
        Cookie: Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""),
      };

      const response = await request(app.server)
        .patch("/api/personal-loan-applications/PL-2025-000001")
        .set(headers)
        .send({ application: draft, status: "Pending Verification" });

      expect(response.status).toBe(200);
      expect(response.body.application.status).toBe("Pending Verification");
      expect(updateDraft).toHaveBeenCalledWith(
        "PL-2025-000001",
        { application: draft, status: "Pending Verification" },
        "00000000-0000-4000-8000-000000000001",
      );
    } finally {
      updateDraft.mockRestore();
    }
  });
});
