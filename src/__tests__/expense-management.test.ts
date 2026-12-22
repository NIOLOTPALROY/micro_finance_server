import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";
import { pool } from "../shared/database/pool";
import { spyOnPoolQueryPreservingSessions } from "../utils/test/session-aware-pool-query";
import { ExpenseRepository } from "../modules/expense-management/expense.repository";
import type { ExpenseRecord } from "../modules/expense-management/expense.types";

const adminId = "00000000-0000-4000-8000-000000000001";
const employeeId = "00000000-0000-4000-8000-000000000003";
const expenseRecord: ExpenseRecord = {
  id: "EXP-2026-000001",
  title: "Branch electricity bill",
  categoryId: "electricity",
  categoryName: "Electricity",
  locationType: "Head Office",
  branchName: "Head Office",
  vendor: "Example Power",
  expenseDate: "2026-12-03",
  amount: "7200.00",
  gstAmount: "1296.00",
  approvedAmount: "0.00",
  paidAmount: "0.00",
  paymentMethod: "Bank transfer",
  approvalStatus: "Pending",
  createdBy: "Test Employee",
  submittedAt: "2026-12-03T10:00:00.000Z",
  createdAt: "2026-12-03T10:00:00.000Z",
  updatedAt: "2026-12-03T10:00:00.000Z",
};

function sessionCookie(response: {
  headers: Record<string, string | string[] | undefined>;
}): string {
  const cookie = response.headers["set-cookie"];
  return Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? "");
}

describe("expense management", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    app.post("/__tests__/admin-session", async (req, reply) => {
      req.session.userId = adminId;
      req.session.role = "admin";
      return reply.send({ message: "Test session created" });
    });
    app.post("/__tests__/employee-session", async (req, reply) => {
      req.session.userId = employeeId;
      req.session.role = "employee";
      return reply.send({ message: "Test session created" });
    });
    await app.ready();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it("publishes the expense register and approval workflow in Swagger", () => {
    const specification = app.swagger();
    expect(specification.tags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Expenses Management" }),
      ]),
    );
    expect(specification.paths?.["/api/expenses"]?.post?.summary).toBe(
      "Submit an expense for approval",
    );
    expect(specification.paths?.["/api/expenses"]?.get?.summary).toBe(
      "List and filter expenses",
    );
    expect(
      specification.paths?.["/api/expense-approvals/{id}/decision"]?.post?.summary,
    ).toBe("Record an expense approval decision");
    expect(specification.paths?.["/api/expenses"]?.get?.security).toContainEqual({
      sessionCookie: [],
    });
    const expenseContract = JSON.stringify(specification.paths?.["/api/expenses"] ?? {});
    expect(expenseContract).toContain("paymentMethod");
    expect(expenseContract).toContain("expenseDate");
    expect(expenseContract).toContain("branchId");
  });

  it("requires authentication and required expense fields", async () => {
    const unauthenticated = await request(app.server).get("/api/expenses");
    expect(unauthenticated.status).toBe(401);

    const session = await request(app.server).post("/__tests__/admin-session").send();
    const create = vi.spyOn(ExpenseRepository, "create");
    const response = await request(app.server)
      .post("/api/expenses")
      .set("Cookie", sessionCookie(session))
      .send({ title: "Incomplete expense" });

    expect(response.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("creates a Pending expense and normalizes blank Head Office/receipt fields", async () => {
    const create = vi.spyOn(ExpenseRepository, "create").mockResolvedValue(expenseRecord);
    const session = await request(app.server).post("/__tests__/admin-session").send();
    const response = await request(app.server)
      .post("/api/expenses")
      .set("Cookie", sessionCookie(session))
      .send({
        title: "Branch electricity bill",
        categoryId: "electricity",
        expenseDate: "2026-12-03",
        amount: "7200",
        gstAmount: "1296",
        paidAmount: "0",
        locationType: "Head Office",
        branchId: "",
        paymentMethod: "Bank transfer",
        billFileName: "",
      });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      id: expenseRecord.id,
      approvalStatus: "Pending",
      paidAmount: "0.00",
    });
    expect(create).toHaveBeenCalledWith(
      adminId,
      expect.objectContaining({
        locationType: "Head Office",
        branchId: undefined,
        billFileName: undefined,
      }),
    );
  });

  it("passes search and filter parameters to the expense list", async () => {
    const list = vi.spyOn(ExpenseRepository, "list").mockResolvedValue({
      data: [expenseRecord],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    const session = await request(app.server).post("/__tests__/admin-session").send();
    const response = await request(app.server)
      .get("/api/expenses?search=electricity&categoryId=electricity&paymentMethod=Bank%20transfer&from=2026-12-01&to=2026-12-31&approvalStatus=Pending")
      .set("Cookie", sessionCookie(session));

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      total: 1,
      page: 1,
      pageSize: 20,
      data: [expect.objectContaining({ id: expenseRecord.id })],
    });
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({
        search: "electricity",
        categoryId: "electricity",
        paymentMethod: "Bank transfer",
        from: "2026-12-01",
        to: "2026-12-31",
        approvalStatus: "Pending",
      }),
    );
  });

  it("allows categories to be reactivated or deactivated through the update endpoint", async () => {
    const category = {
      id: "electricity",
      name: "Electricity",
      description: "",
      status: "Inactive" as const,
      monthlyBudget: "10000.00",
      annualBudget: "120000.00",
    };
    const update = vi.spyOn(ExpenseRepository, "updateCategory").mockResolvedValue(category);
    const session = await request(app.server).post("/__tests__/admin-session").send();
    const response = await request(app.server)
      .patch("/api/expense-categories/electricity")
      .set("Cookie", sessionCookie(session))
      .send({ isActive: false });

    expect(response.status).toBe(200);
    expect(update).toHaveBeenCalledWith(adminId, "electricity", { isActive: false });
  });

  it("does not pass ignored date filters as unused budget report query parameters", async () => {
    const query = vi.spyOn(pool, "query").mockResolvedValue({
      rows: [],
      command: "SELECT",
      rowCount: 0,
      oid: 0,
      fields: [],
    } as never);

    await ExpenseRepository.expenseReport("budget-utilization", {
      from: "2026-12-01",
      to: "2026-12-31",
      branchId: "00000000-0000-4000-8000-000000000010",
    });

    const [sql, values] = query.mock.calls[0] ?? [];
    expect(sql).toContain("$1");
    expect(values).toEqual(["00000000-0000-4000-8000-000000000010"]);
  });

  it("requires expense-approval permission and delegates valid decisions", async () => {
    const permissionQuery = spyOnPoolQueryPreservingSessions(() => ({
      rows: [{ "?column?": 1 }],
      command: "SELECT",
      rowCount: 1,
      oid: 0,
      fields: [],
    }));
    const decide = vi.spyOn(ExpenseRepository, "decide").mockResolvedValue({
      id: "00000000-0000-4000-8000-000000000010",
      expenseId: expenseRecord.id,
      expenseTitle: expenseRecord.title,
      vendor: expenseRecord.vendor,
      amount: "8496.00",
      categoryName: expenseRecord.categoryName,
      branchName: "Main Branch",
      submittedBy: expenseRecord.createdBy,
      submittedAt: expenseRecord.submittedAt,
      approvalStatus: "Approved",
      approverName: "Test Approver",
      approvalDate: "2026-12-04T10:00:00.000Z",
      remarks: "Verified receipt.",
    });
    const session = await request(app.server).post("/__tests__/employee-session").send();
    const response = await request(app.server)
      .post(`/api/expense-approvals/${expenseRecord.id}/decision`)
      .set("Cookie", sessionCookie(session))
      .send({ decision: "Approved", remarks: "Verified receipt." });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ approvalStatus: "Approved" });
    expect(permissionQuery).toHaveBeenCalledWith(expect.stringContaining("employee_permissions"), [
      employeeId,
      "expenses.approve",
    ]);
    expect(decide).toHaveBeenCalledWith(employeeId, expenseRecord.id, {
      decision: "Approved",
      remarks: "Verified receipt.",
    });
  });

  it("rejects approval when the employee lacks the permission", async () => {
    spyOnPoolQueryPreservingSessions(() => ({
      rows: [],
      command: "SELECT",
      rowCount: 0,
      oid: 0,
      fields: [],
    }));
    const decide = vi.spyOn(ExpenseRepository, "decide");
    const session = await request(app.server).post("/__tests__/employee-session").send();
    const response = await request(app.server)
      .post(`/api/expense-approvals/${expenseRecord.id}/decision`)
      .set("Cookie", sessionCookie(session))
      .send({ decision: "Approved", remarks: "Verified receipt." });

    expect(response.status).toBe(403);
    expect(decide).not.toHaveBeenCalled();
  });
});
