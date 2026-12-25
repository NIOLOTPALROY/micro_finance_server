import { createCipheriv } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";
import { pool } from "../shared/database/pool";
import { spyOnPoolQueryPreservingSessions } from "../utils/test/session-aware-pool-query";
import { PersonalLoanApplicationRepository } from "../modules/personal-loan-management/personal-loan-application.repository";
import { PersonalLoanAccountRepository } from "../modules/personal-loan-management/personal-loan-account.repository";
import { PersonalLoanDisbursementProofRepository } from "../modules/personal-loan-management/personal-loan-disbursement-proof.repository";
import * as personalLoanProofStorage from "../modules/personal-loan-management/personal-loan-disbursement-proof.storage";
import type {
  PersonalLoanApplication,
  PersonalLoanApplicationDraft,
  PersonalLoanApplicationSummary,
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
  applicationDecision: null,
  applicationDecisionByName: null,
  applicationDecisionAt: null,
  applicationDecisionNote: null,
  disbursementDecision: null,
  disbursementDecisionByName: null,
  disbursementDecisionAt: null,
  disbursementDecisionNote: null,
  disbursementProofStatus: null,
  internalNotes: [],
  activity: [{
    action: "Draft saved",
    actor: "Admin",
    date: "2025-01-15T12:00:00.000Z",
  }],
};

const listedApplication: PersonalLoanApplicationSummary = {
  id: savedApplication.id,
  status: savedApplication.status,
  submittedAt: savedApplication.submittedAt,
  verificationStatus: savedApplication.verificationStatus,
  verificationOfficer: savedApplication.verificationOfficer,
  verificationResult: savedApplication.verificationResult,
  currentApprovalLevel: savedApplication.currentApprovalLevel,
  assignedApprover: savedApplication.assignedApprover,
  applicationDecisionByName: savedApplication.applicationDecisionByName,
  applicationDecisionAt: savedApplication.applicationDecisionAt,
  disbursementProofStatus: savedApplication.disbursementProofStatus,
  loanType: "Personal",
  applicantName: savedApplication.applicantName,
  memberId: savedApplication.memberId,
  mobileNumber: savedApplication.mobileNumber,
  branch: savedApplication.branch,
  requestedAmount: savedApplication.requestedAmount,
  purpose: savedApplication.purpose,
  applicationDate: savedApplication.applicationDate,
  assignedEmployee: savedApplication.assignedEmployee,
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
    app.post("/__tests__/employee-session", async (req, reply) => {
      req.session.userId = "00000000-0000-4000-8000-000000000002";
      req.session.role = "employee";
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
    const getApplication = paths?.["/api/personal-loan-applications/{id}"]?.get;
    const create = paths?.["/api/personal-loan-applications"]?.post;
    const update = paths?.["/api/personal-loan-applications/{id}"]?.patch;
    const verify = paths?.["/api/personal-loan-applications/{id}/verify"]?.post;
    const decision = paths?.["/api/personal-loan-applications/{id}/decision"]?.post;
    const disburse = paths?.["/api/personal-loan-applications/{id}/disburse"]?.post;
    const disbursementRejection = paths?.["/api/personal-loan-applications/{id}/disbursement-rejection"]?.post;
    const accounts = paths?.["/api/personal-loan-accounts"]?.get;
    const collections = paths?.["/api/personal-loan-collections"]?.get;
    const repaymentHistory = paths?.["/api/personal-loan-repayments"]?.get;
    const mobileList = paths?.["/api/mobile/loan-applications"]?.get;
    const proofUpload = paths?.["/api/mobile/loan-applications/{id}/disbursement-proof/upload"]?.post;
    const proofComplete = paths?.["/api/mobile/loan-applications/{id}/disbursement-proof/complete"]?.post;
    const proofUploadImage = paths?.["/api/mobile/loan-applications/{id}/disbursement-proof/upload-image"]?.post;
    const proofDownload = paths?.["/api/personal-loan-applications/{id}/disbursement-proof"]?.get;
    const overdue = paths?.["/api/personal-loan-accounts/overdue"]?.get;
    const account = paths?.["/api/personal-loan-accounts/{id}"]?.get;
    const repayment = paths?.["/api/personal-loan-accounts/{id}/repayments"]?.post;

    expect(officers?.summary).toContain("loan officers");
    expect(JSON.stringify(officers?.responses)).toContain("employees");
    expect(list?.summary).toBe("List personal loan applications");
    expect(list?.description).toContain("server-side pagination");
    expect(getApplication?.summary).toBe("Get a personal loan application");
    expect(JSON.stringify(getApplication?.responses)).toContain("applicationDecisionAt");
    expect(JSON.stringify(list?.responses)).toContain("verificationStatus");
    expect(JSON.stringify(list?.responses)).not.toContain('"guarantor"');
    expect(JSON.stringify(list?.responses)).not.toContain('"repayment"');
    expect(JSON.stringify(list?.responses)).not.toContain('"documents"');
    expect(create?.summary).toBe("Create a personal loan application");
    expect(JSON.stringify(create)).toContain("memberRecordId");
    expect(JSON.stringify(create?.responses)).toContain("201");
    expect(update?.summary).toBe("Update or resubmit a personal loan application");
    expect(JSON.stringify(update?.parameters)).toContain("^PL-[0-9]{4}-[0-9]{6,}$");
    expect(JSON.stringify(update?.responses)).toContain("404");
    expect(verify?.summary).toBe("Verify a personal loan application");
    expect(decision?.summary).toBe("Accept or reject a personal loan application");
    expect(JSON.stringify(decision)).toContain("accept");
    expect(disburse?.summary).toBe("Approve and disburse a personal loan");
    expect(disbursementRejection?.summary).toBe("Reject a personal loan disbursement");
    expect(JSON.stringify(list?.responses)).toContain("Disbursed");
    expect(JSON.stringify(list?.responses)).toContain("Pending Disbursement");
    expect(JSON.stringify(list?.responses)).toContain("Disbursement Rejected");
    expect(JSON.stringify(list?.responses)).toContain("applicationDecisionByName");
    expect(JSON.stringify(getApplication?.responses)).toContain("disbursementDecisionNote");
    expect(accounts?.summary).toBe("List personal loan accounts");
    expect(collections?.summary).toBe("List personal loan installments for collection");
    expect(JSON.stringify(collections)).toContain("overdue");
    expect(repaymentHistory?.summary).toBe("List recorded personal loan repayments");
    expect(mobileList?.summary).toContain("authenticated employee");
    expect(mobileList?.tags).toContain("Mobile loan agent");
    expect(mobileList?.security).toContainEqual({ sessionCookie: [] });
    expect(proofUpload?.summary).toContain("private S3 upload");
    expect(proofUpload?.security).toContainEqual({ sessionCookie: [] });
    expect(proofComplete?.summary).toContain("complete the S3");
    expect(proofComplete?.security).toContainEqual({ sessionCookie: [] });
    expect(proofUploadImage?.summary).toContain("through the API");
    expect(proofUploadImage?.description).toContain("multipart/form-data");
    expect(proofUploadImage?.security).toContainEqual({ sessionCookie: [] });
    expect(JSON.stringify(proofUploadImage)).toContain('"multipart/form-data"');
    expect(JSON.stringify(proofUploadImage)).toContain('"format":"binary"');
    expect(proofDownload?.summary).toContain("current disbursement proof");
    expect(getApplication?.tags).toContain("Mobile loan agent");
    expect(getApplication?.security).toContainEqual({ sessionCookie: [] });
    expect(overdue?.summary).toBe("List overdue personal loan accounts");
    expect(account?.summary).toBe("Get a personal loan account");
    expect(repayment?.summary).toBe("Record a personal loan repayment");
    expect(JSON.stringify(account?.responses)).toContain("schedule");
    expect(JSON.stringify(repayment)).toContain("paymentMethod");
  });

  it("returns filtered account pages without decrypted application fields", async () => {
    const findAll = vi.spyOn(PersonalLoanAccountRepository, "findAll").mockResolvedValue({
      data: [{
        id: "PLA-2025-000001",
        applicationId: "PL-2025-000001",
        memberRecordId: "00000000-0000-4000-8000-000000000003",
        memberId: "MEM-0001",
        customerName: "Test Member",
        mobileNumber: "9000000000",
        branch: "Central",
        loanDate: "2025-01-15",
        amount: 10000,
        interest: 1200,
        payable: 11200,
        payment: 0,
        due: 11200,
        status: "Active",
      }],
      total: 41,
    });

    try {
      const client = request.agent(app.server);
      await client.post("/__tests__/admin-session").send();
      const response = await client.get(
        "/api/personal-loan-accounts?page=2&limit=10&search=MEM-0001&status=Active",
      );

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ total: 41, page: 2, limit: 10 });
      expect(response.body.data[0]).not.toHaveProperty("purpose");
      expect(response.body.data[0]).not.toHaveProperty("guarantor");
      expect(findAll).toHaveBeenCalledWith({
        page: 2,
        limit: 10,
        search: "MEM-0001",
        status: "Active",
      });
    } finally {
      findAll.mockRestore();
    }
  });

  it("passes collection search filters to the persisted installment query", async () => {
    const findCollections = vi.spyOn(
      PersonalLoanAccountRepository,
      "findCollectionInstallments",
    ).mockResolvedValue({
      data: [],
      total: 0,
      summary: { scheduled: 0, paid: 0, outstanding: 0 },
    });

    try {
      const client = request.agent(app.server);
      await client.post("/__tests__/admin-session").send();
      const response = await client.get(
        "/api/personal-loan-collections?search=MEM-0001&status=unpaid&page=2&limit=10",
      );

      expect(response.status).toBe(200);
      expect(findCollections).toHaveBeenCalledWith({
        fromDate: undefined,
        toDate: undefined,
        search: "MEM-0001",
        status: "unpaid",
        page: 2,
        limit: 10,
      });
    } finally {
      findCollections.mockRestore();
    }
  });

  it("allows an employee mobile client to list applications and complete a proof upload", async () => {
    const permissionQuery = spyOnPoolQueryPreservingSessions(() => ({
      rows: [{}],
      rowCount: 1,
    }));
    const listApplications = vi.spyOn(
      PersonalLoanDisbursementProofRepository,
      "findAgentApplications",
    ).mockResolvedValue({
      data: [],
      pagination: { page: 2, limit: 5, total: 0, totalPages: 0 },
    });
    const proof = {
      id: "00000000-0000-4000-8000-000000000022",
      fileName: "proof.jpg",
      contentType: "image/jpeg",
      fileSize: 20 * 1024 * 1024,
      status: "Pending Upload" as const,
      uploadedByName: "Agent",
      uploadedAt: null,
    };
    const createUploadUrl = vi.spyOn(
      personalLoanProofStorage,
      "createPersonalLoanProofUpload",
    ).mockResolvedValue({
      proofId: proof.id,
      key: "pending/PL-2025-000001/proof.jpg",
      upload: {
        method: "POST",
        fileField: "file",
        url: "https://proofs.example.test",
        fields: { key: "pending/proof.jpg" },
        expiresIn: 300,
      },
    });
    const saveUpload = vi.spyOn(
      PersonalLoanDisbursementProofRepository,
      "createUpload",
    ).mockResolvedValue(proof);
    const prepareProxyUpload = vi.spyOn(
      personalLoanProofStorage,
      "preparePersonalLoanProofUpload",
    ).mockReturnValue({
      proofId: proof.id,
      key: "loans/personal/disbursement-proofs/pending/PL-2025-000001/proof.jpg",
    });
    const storeProxyUpload = vi.spyOn(
      personalLoanProofStorage,
      "storePersonalLoanProofUpload",
    ).mockResolvedValue();
    const completeUpload = vi.spyOn(
      PersonalLoanDisbursementProofRepository,
      "completeUpload",
    ).mockResolvedValue({ ...proof, status: "Uploaded", uploadedAt: "2025-01-15T12:00:00.000Z" });

    try {
      const client = request.agent(app.server);
      await client.post("/__tests__/employee-session").send();
      const list = await client.get(
        "/api/mobile/loan-applications?page=2&limit=5&search=MEM-0001&status=Pending%20Disbursement",
      );
      expect(list.status).toBe(200);
      expect(listApplications).toHaveBeenCalledWith({
        page: 2,
        limit: 5,
        search: "MEM-0001",
        status: "Pending Disbursement",
      });

      const oversizedUpload = await client
        .post("/api/mobile/loan-applications/PL-2025-000001/disbursement-proof/upload")
        .send({
          fileName: proof.fileName,
          contentType: proof.contentType,
          fileSize: 20 * 1024 * 1024 + 1,
        });
      expect(oversizedUpload.status).toBe(400);
      expect(createUploadUrl).not.toHaveBeenCalled();

      const upload = await client
        .post("/api/mobile/loan-applications/PL-2025-000001/disbursement-proof/upload")
        .send({ fileName: proof.fileName, contentType: proof.contentType, fileSize: proof.fileSize });
      expect(upload.status).toBe(200);
      expect(upload.body.upload.url).toBe("https://proofs.example.test");
      expect(saveUpload).toHaveBeenCalledWith(expect.objectContaining({
        applicationNumber: "PL-2025-000001",
        proofId: proof.id,
      }));

      const imageBytes = Buffer.from([0xff, 0xd8, 0xff]);
      const proxyUpload = await client
        .post("/api/mobile/loan-applications/PL-2025-000001/disbursement-proof/upload-image")
        .attach("file", imageBytes, { filename: proof.fileName, contentType: proof.contentType });
      expect(proxyUpload.status).toBe(200);
      expect(proxyUpload.body.proof.status).toBe("Uploaded");
      expect(prepareProxyUpload).toHaveBeenCalledWith({
        applicationNumber: "PL-2025-000001",
        fileName: proof.fileName,
        contentType: proof.contentType,
        fileSize: imageBytes.byteLength,
      });
      expect(storeProxyUpload).toHaveBeenCalledWith(expect.objectContaining({
        applicationNumber: "PL-2025-000001",
        key: "loans/personal/disbursement-proofs/pending/PL-2025-000001/proof.jpg",
        contentType: proof.contentType,
        bytes: imageBytes,
      }));

      const complete = await client
        .post("/api/mobile/loan-applications/PL-2025-000001/disbursement-proof/complete")
        .send({ proofId: proof.id });
      expect(complete.status).toBe(200);
      expect(complete.body.proof.status).toBe("Uploaded");
      expect(permissionQuery).toHaveBeenCalled();
    } finally {
      permissionQuery.mockRestore();
      listApplications.mockRestore();
      createUploadUrl.mockRestore();
      saveUpload.mockRestore();
      prepareProxyUpload.mockRestore();
      storeProxyUpload.mockRestore();
      completeUpload.mockRestore();
    }
  });

  it("binds the uploading employee in the proof completion update", async () => {
    const actorId = "00000000-0000-4000-8000-000000000011";
    const proofId = "00000000-0000-4000-8000-000000000022";
    const verifiedKey = "loans/personal/disbursement-proofs/verified/PL-2025-000001/proof.jpg";
    const pendingProof = {
      id: proofId,
      application_id: "00000000-0000-4000-8000-000000000033",
      application_number: "PL-2025-000001",
      application_status: "Pending Disbursement",
      uploaded_by: actorId,
      uploaded_by_name: "Agent",
      file_name: "proof.jpg",
      s3_key: "loans/personal/disbursement-proofs/pending/PL-2025-000001/proof.jpg",
      content_type: "image/jpeg",
      file_size: 3,
      status: "Pending Upload" as const,
      uploaded_at: null,
    };
    const uploadedProof = {
      ...pendingProof,
      s3_key: verifiedKey,
      status: "Uploaded" as const,
      uploaded_at: new Date("2025-01-15T12:00:00.000Z"),
    };
    const client = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [], rowCount: null })
        .mockResolvedValueOnce({ rows: [pendingProof], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [uploadedProof], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: null }),
      release: vi.fn(),
    };
    const connect = vi.spyOn(pool, "connect").mockResolvedValue(client as never);
    const finalize = vi.spyOn(
      personalLoanProofStorage,
      "finalizePersonalLoanProofUpload",
    ).mockResolvedValue(verifiedKey);

    try {
      const result = await PersonalLoanDisbursementProofRepository.completeUpload({
        applicationNumber: "PL-2025-000001",
        proofId,
        actorId,
      });
      expect(result.status).toBe("Uploaded");
      const proofUpdate = client.query.mock.calls.find(([sql]) =>
        typeof sql === "string" && sql.includes("UPDATE personal_loan_disbursement_proofs")
      );
      expect(proofUpdate?.[0]).toContain("uploaded_by = $2");
      expect(proofUpdate?.[1]).toEqual([proofId, actorId, verifiedKey, expect.any(Date)]);
    } finally {
      connect.mockRestore();
      finalize.mockRestore();
    }
  });

  it("returns a temporary reviewer URL without exposing the S3 key", async () => {
    const proof = {
      id: "00000000-0000-4000-8000-000000000022",
      fileName: "proof.jpg",
      contentType: "image/jpeg",
      fileSize: 1024,
      status: "Uploaded" as const,
      uploadedByName: "Agent",
      uploadedAt: "2025-01-15T12:00:00.000Z",
      s3Key: "verified/PL-2025-000001/proof.jpg",
    };
    const currentProof = vi.spyOn(
      PersonalLoanDisbursementProofRepository,
      "getCurrentProof",
    ).mockResolvedValue(proof);
    const downloadUrl = vi.spyOn(
      personalLoanProofStorage,
      "createPersonalLoanProofDownload",
    ).mockResolvedValue({ url: "https://proofs.example.test/download", expiresIn: 300 });

    try {
      const client = request.agent(app.server);
      await client.post("/__tests__/admin-session").send();
      const response = await client.get(
        "/api/personal-loan-applications/PL-2025-000001/disbursement-proof",
      );
      expect(response.status).toBe(200);
      expect(response.body.proof.downloadUrl).toBe("https://proofs.example.test/download");
      expect(response.body.proof).not.toHaveProperty("s3Key");
      expect(downloadUrl).toHaveBeenCalledWith({
        applicationNumber: "PL-2025-000001",
        key: proof.s3Key,
        contentType: proof.contentType,
      });
    } finally {
      currentProof.mockRestore();
      downloadUrl.mockRestore();
    }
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

    const returnWithoutNote = await request(app.server)
      .post("/api/personal-loan-applications/PL-2025-000001/verify")
      .set(headers)
      .send({ decision: "return" });
    expect(returnWithoutNote.status).toBe(400);

    const rejectWithoutNote = await request(app.server)
      .post("/api/personal-loan-applications/PL-2025-000001/decision")
      .set(headers)
      .send({ decision: "reject", note: "   " });
    expect(rejectWithoutNote.status).toBe(400);

    const disbursementRejectWithoutNote = await request(app.server)
      .post("/api/personal-loan-applications/PL-2025-000001/disbursement-rejection")
      .set(headers)
      .send({ note: "  " });
    expect(disbursementRejectWithoutNote.status).toBe(400);
  });

  it("lists only active employees for the loan officer dropdown", async () => {
    const query = spyOnPoolQueryPreservingSessions(() => ({
      rows: [{ id: "00000000-0000-4000-8000-000000000004", name: "Loan Officer" }],
      rowCount: 1,
    }));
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
    const findSummaries = vi
      .spyOn(PersonalLoanApplicationRepository, "findSummaries")
      .mockResolvedValue({ data: [listedApplication], total: 1 });
    const findById = vi
      .spyOn(PersonalLoanApplicationRepository, "findById")
      .mockResolvedValue(savedApplication);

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
      expect(listed.body.data[0]).toHaveProperty("purpose", "Education");
      expect(listed.body.data[0]).not.toHaveProperty("guarantor");
      expect(listed.body.data[0]).not.toHaveProperty("loan");
      expect(listed.body.data[0]).not.toHaveProperty("documents");
      expect(listed.body).toMatchObject({ page: 1, limit: 8, total: 1 });
      expect(findSummaries).toHaveBeenCalledWith({ page: 1, limit: 8 });

      const fetched = await request(app.server)
        .get("/api/personal-loan-applications/PL-2025-000001")
        .set(headers);
      expect(fetched.status).toBe(200);
      expect(fetched.body.application.applicationDecision).toBeNull();
      expect(fetched.body.application.disbursementDecisionNote).toBeNull();
      expect(findById).toHaveBeenCalledWith("PL-2025-000001");
    } finally {
      create.mockRestore();
      findSummaries.mockRestore();
      findById.mockRestore();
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

  it("allows the creator to correct and resubmit a returned application", async () => {
    const key = Buffer.from("22".repeat(32), "hex");
    const nonce = Buffer.from("000102030405060708090a0b", "hex");
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    const correctedApplication = {
      ...draft,
      applicantName: "Test Member",
      memberId: "MEM-0001",
      mobileNumber: "9000000000",
      branch: "Central",
      member: {
        ...draft.member,
        registrationDate: "2024-01-01",
        kycStatus: "Verified",
        address: "Test address",
      },
    };
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(correctedApplication), "utf8"),
      cipher.final(),
    ]);
    const updatedRow = {
      application_number: savedApplication.id,
      member_id: draft.memberRecordId,
      member_number: draft.memberId,
      status: "Pending Verification" as const,
      applicant_name: draft.applicantName,
      mobile_number: draft.mobileNumber,
      branch_name: draft.branch,
      requested_amount: draft.requestedAmount,
      application_date: draft.applicationDate,
      application_data_nonce: nonce,
      application_data_ciphertext: ciphertext,
      application_data_auth_tag: cipher.getAuthTag(),
      created_at: new Date("2025-01-15T12:00:00.000Z"),
      submitted_at: new Date("2025-01-16T12:00:00.000Z"),
      created_by_name: "Admin",
      activity: [...savedApplication.activity, {
        action: "Application resubmitted",
        actor: "Admin",
        date: "2025-01-16T12:00:00.000Z",
      }],
      internal_notes: ["Please correct the repayment date."],
      verification_status: "Pending" as const,
      verification_officer: "Unassigned",
      verification_result: "Not reviewed",
      current_approval_level: "Not started",
      assigned_approver: "Unassigned",
    };
    const previousKey = process.env.MEMBER_DATA_ENCRYPTION_KEY;
    process.env.MEMBER_DATA_ENCRYPTION_KEY = key.toString("hex");
    const query = vi.spyOn(pool, "query")
      .mockResolvedValueOnce({
        rows: [{
          created_by: "00000000-0000-4000-8000-000000000001",
          status: "Returned for Correction",
        }],
        rowCount: 1,
      } as never)
      .mockResolvedValueOnce({
        rows: [{
          id: draft.memberRecordId,
          member_number: draft.memberId,
          first_name: "Test",
          last_name: "Member",
          mobile_number: draft.mobileNumber,
          registration_date: "2024-01-01",
          branch_name: draft.branch,
          kyc_status: "Verified",
          present_address: "Test address",
          village_town: null,
          district: null,
          state: null,
          pin_code: null,
        }],
        rowCount: 1,
      } as never)
      .mockResolvedValueOnce({ rows: [{ name: "Admin" }], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [updatedRow], rowCount: 1 } as never);

    try {
      const application = await PersonalLoanApplicationRepository.updateDraft(
        savedApplication.id,
        { application: draft, status: "Pending Verification" },
        "00000000-0000-4000-8000-000000000001",
      );

      expect(application.status).toBe("Pending Verification");
      expect(application.verificationStatus).toBe("Pending");
      expect(application.verificationResult).toBe("Not reviewed");
      expect(query).toHaveBeenNthCalledWith(
        4,
        expect.stringContaining("AND pa.status = $18"),
        expect.arrayContaining(["Returned for Correction"]),
      );
    } finally {
      query.mockRestore();
      if (previousKey === undefined) delete process.env.MEMBER_DATA_ENCRYPTION_KEY;
      else process.env.MEMBER_DATA_ENCRYPTION_KEY = previousKey;
    }
  });

  it("returns persisted application/account wrappers from transition and disbursement routes", async () => {
    const transition = vi
      .spyOn(PersonalLoanApplicationRepository, "transition")
      .mockResolvedValueOnce({ ...savedApplication, status: "Pending Approval" })
      .mockResolvedValueOnce({
        ...savedApplication,
        status: "Pending Disbursement",
        applicationDecision: "Accepted",
      });
    const account = {
      id: "PLA-2025-000001",
      applicationId: "PL-2025-000001",
      memberRecordId: draft.memberRecordId,
      memberId: draft.memberId,
      customerName: draft.applicantName,
      mobileNumber: draft.mobileNumber,
      branch: draft.branch,
      loanDate: "2025-01-15",
      amount: 10000,
      interest: 1200,
      payable: 11200,
      payment: 0,
      due: 11200,
      status: "Active" as const,
      product: draft.loan.product,
      purpose: draft.purpose,
      guarantor: draft.guarantor,
      schedule: [{
        installmentNumber: 1,
        dueDate: "2025-02-15",
        amount: 11200,
        paidAmount: 0,
        status: "Pending" as const,
      }],
      transactions: [],
    };
    const disburse = vi
      .spyOn(PersonalLoanAccountRepository, "createFromApprovedApplication")
      .mockResolvedValue(account);
    const rejectDisbursement = vi
      .spyOn(PersonalLoanApplicationRepository, "rejectDisbursement")
      .mockResolvedValue({
        ...savedApplication,
        status: "Disbursement Rejected",
        disbursementDecision: "Rejected",
        disbursementDecisionByName: "Admin",
        disbursementDecisionAt: "2025-01-15T12:00:00.000Z",
        disbursementDecisionNote: "Funding unavailable",
      });

    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const cookie = session.headers["set-cookie"];
      const headers = {
        Cookie: Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""),
      };
      const verified = await request(app.server)
        .post("/api/personal-loan-applications/PL-2025-000001/verify")
        .set(headers)
        .send({ decision: "pass", note: "Verified" });
      expect(verified.status).toBe(200);
      expect(verified.body.application.status).toBe("Pending Approval");

      const decided = await request(app.server)
        .post("/api/personal-loan-applications/PL-2025-000001/decision")
        .set(headers)
        .send({ decision: "accept" });
      expect(decided.status).toBe(200);
      expect(decided.body.application.status).toBe("Pending Disbursement");
      expect(decided.body.application.applicationDecision).toBe("Accepted");

      const disbursed = await request(app.server)
        .post("/api/personal-loan-applications/PL-2025-000001/disburse")
        .set(headers)
        .send({ disbursementDate: "2025-01-15" });
      expect(disbursed.status).toBe(200);
      expect(disbursed.body.account).toMatchObject({
        id: "PLA-2025-000001",
        applicationId: "PL-2025-000001",
        schedule: account.schedule,
      });
      expect(transition).toHaveBeenNthCalledWith(
        1,
        "PL-2025-000001",
        "verify",
        { decision: "pass", note: "Verified" },
        "00000000-0000-4000-8000-000000000001",
      );
      expect(disburse).toHaveBeenCalledWith(
        "PL-2025-000001",
        { disbursementDate: "2025-01-15" },
        "00000000-0000-4000-8000-000000000001",
      );

      const rejected = await request(app.server)
        .post("/api/personal-loan-applications/PL-2025-000001/disbursement-rejection")
        .set(headers)
        .send({ note: "Funding unavailable" });
      expect(rejected.status).toBe(200);
      expect(rejected.body.application).toMatchObject({
        status: "Disbursement Rejected",
        disbursementDecision: "Rejected",
        disbursementDecisionNote: "Funding unavailable",
      });
      expect(rejectDisbursement).toHaveBeenCalledWith(
        "PL-2025-000001",
        "Funding unavailable",
        "00000000-0000-4000-8000-000000000001",
      );
    } finally {
      transition.mockRestore();
      disburse.mockRestore();
      rejectDisbursement.mockRestore();
    }
  });
});
