import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";
import { pool } from "../shared/database/pool";
import {
  GroupLoanError,
  GroupLoanRepository,
} from "../modules/group-loan-management/group-loan.repository";

const actorId = "00000000-0000-4000-8000-000000000001";
const memberIds = [
  "00000000-0000-4000-8000-000000000011",
  "00000000-0000-4000-8000-000000000012",
];
const groupNumber = "GRP-2025-000001";
const applicationNumber = "GLA-2025-000001";

const applicationData = {
  loanType: "Group",
  group: {
    id: groupNumber,
    leaderId: memberIds[0],
    members: memberIds.map((id) => ({ id })),
  },
  terms: {
    memberAllocations: memberIds.map((memberId) => ({ memberId, amount: 500 })),
  },
};

function mockUpdateClient(status: "Draft" | "Pending Verification") {
  const client = {
    query: vi.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: null })
      .mockResolvedValueOnce({
        rows: [{ id: "application-row-id", created_by: actorId, status: "Draft" }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({
        rows: [{
          id: "00000000-0000-4000-8000-000000000021",
          group_number: groupNumber,
          name: "Test Group",
          status: "Eligible",
          branch_name: "Central",
        }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({
        rows: memberIds.map((id) => ({ id })),
        rowCount: memberIds.length,
      })
      .mockResolvedValueOnce({ rows: [{ name: "Admin" }], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{
          id: "application-row-id",
          application_number: applicationNumber,
          status,
          requested_amount: "1000.00",
          purpose: "Small business",
          application_date: "2025-01-15",
          assigned_employee: "Admin",
          application_data: {
            ...applicationData,
            group: {
              ...applicationData.group,
              members: memberIds.map((id) => ({ id, kycStatus: "Pending" })),
            },
          },
          submitted_at: status === "Draft" ? null : new Date("2025-01-16T00:00:00.000Z"),
        }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{
          action: status === "Draft" ? "Draft updated" : "Application submitted",
          actor: "Admin",
          date: new Date("2025-01-16T00:00:00.000Z"),
          note: null,
        }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: null }),
    release: vi.fn(),
  };
  return client;
}

describe("group loan application editing", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    app.post("/__tests__/admin-session", async (req, reply) => {
      req.session.userId = actorId;
      req.session.role = "admin";
      return reply.send({ message: "Test session created" });
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each(["Draft", "Pending Verification"] as const)(
    "updates a creator-owned draft as %s after revalidating its group, members, and allocations",
    async (status) => {
      const client = mockUpdateClient(status);
      const connect = vi.spyOn(pool, "connect").mockResolvedValue(client as never);

      try {
        const saved = await GroupLoanRepository.updateDraft(
          applicationNumber,
          {
            groupId: groupNumber,
            leaderMemberId: memberIds[0],
            requestedAmount: 1000,
            purpose: "Small business",
            applicationDate: "2025-01-15",
            assignedEmployee: "Admin",
            applicationData,
            status,
          },
          actorId,
        );

        expect(saved).toMatchObject({
          id: applicationNumber,
          status,
          requestedAmount: 1000,
          activity: [{ action: status === "Draft" ? "Draft updated" : "Application submitted" }],
        });
        expect(saved.group).toEqual(applicationData.group);
        expect(client.query).toHaveBeenCalledWith(
          expect.stringContaining("AND status = 'Draft'"),
          expect.arrayContaining([applicationNumber, actorId]),
        );
        expect(client.query).toHaveBeenCalledWith(
          expect.stringContaining("FROM loan_group_members group_member"),
          [expect.anything(), memberIds],
        );
        expect(client.query).toHaveBeenLastCalledWith("COMMIT");
        expect(client.release).toHaveBeenCalledOnce();
      } finally {
        connect.mockRestore();
      }
    },
  );

  it.each([
    ["another creator", "Draft", "00000000-0000-4000-8000-000000000002"],
    ["a submitted application", "Pending Verification", actorId],
  ] as const)("rejects editing %s", async (_description, currentStatus, createdBy) => {
    const client = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [], rowCount: null })
        .mockResolvedValueOnce({
          rows: [{ id: "application-row-id", created_by: createdBy, status: currentStatus }],
          rowCount: 1,
        })
        .mockResolvedValueOnce({ rows: [], rowCount: null }),
      release: vi.fn(),
    };
    const connect = vi.spyOn(pool, "connect").mockResolvedValue(client as never);

    try {
      await expect(GroupLoanRepository.updateDraft(
        applicationNumber,
        {
          groupId: groupNumber,
          leaderMemberId: memberIds[0],
          requestedAmount: 1000,
          purpose: "Small business",
          applicationDate: "2025-01-15",
          assignedEmployee: "Admin",
          applicationData,
          status: "Pending Verification",
        },
        actorId,
      )).rejects.toMatchObject({
        statusCode: 404,
        message: "Group loan application not found.",
      } satisfies Partial<GroupLoanError>);
      expect(client.query).toHaveBeenLastCalledWith("ROLLBACK");
      expect(client.release).toHaveBeenCalledOnce();
    } finally {
      connect.mockRestore();
    }
  });

  it("exposes draft updates through the create-permission protected API route", async () => {
    const updateDraft = vi.spyOn(GroupLoanRepository, "updateDraft")
      .mockResolvedValue({ id: applicationNumber, status: "Pending Verification" });

    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const cookie = session.headers["set-cookie"];
      const headers = {
        Cookie: Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? ""),
      };
      const response = await request(app.server)
        .patch(`/api/group-loan-applications/${applicationNumber}`)
        .set(headers)
        .send({
          application: {
            ...applicationData,
            groupId: groupNumber,
            requestedAmount: 1000,
            purpose: "Small business",
            applicationDate: "2025-01-15",
            assignedEmployee: "Admin",
          },
          status: "Pending Verification",
        });

      expect(response.status).toBe(200);
      expect(response.body.application.status).toBe("Pending Verification");
      expect(updateDraft).toHaveBeenCalledWith(
        applicationNumber,
        expect.objectContaining({
          groupId: groupNumber,
          leaderMemberId: memberIds[0],
          status: "Pending Verification",
        }),
        actorId,
      );
      const invalidStatus = await request(app.server)
        .patch(`/api/group-loan-applications/${applicationNumber}`)
        .send({
          application: {
            groupId: groupNumber,
            requestedAmount: 1000,
            purpose: "Small business",
            applicationDate: "2025-01-15",
            assignedEmployee: "Admin",
          },
          status: "Pending Approval",
        });
      expect(invalidStatus.status).toBe(400);
      expect(updateDraft).toHaveBeenCalledOnce();
    } finally {
      updateDraft.mockRestore();
    }
  }, 30_000);
});
