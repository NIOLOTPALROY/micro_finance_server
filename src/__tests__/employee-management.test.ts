import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";
import { requirePermission } from "../modules/auth/auth.middleware";
import { EmployeeRepository } from "../modules/employee-management/employee.repository";
import { HrTemplateStorageError } from "../modules/hr-management/hr-template-storage";
import { spyOnPoolQueryPreservingSessions } from "../utils/test/session-aware-pool-query";
import type {
  Employee,
  EmployeeSummary,
} from "../modules/employee-management/employee.types";

const employee: Employee = {
  id: "00000000-0000-4000-8000-000000000003",
  employee_number: "EMP-000001",
  name: "Test Employee",
  first_name: "Test",
  last_name: "Employee",
  email: "employee@example.test",
  mobile_number: "9000000000",
  branch_id: "00000000-0000-4000-8000-000000000004",
  branch_name: "Main Branch",
  joining_date: "2026-01-01",
  department: "Operations",
  designation: "Officer",
  status: "active",
  date_of_birth: null,
  gender: null,
  emergency_contact: null,
  present_address: null,
  permanent_address: null,
  state: null,
  district: null,
  pin_code: null,
  reporting_manager: null,
  employment_type: "Full-time",
  probation_period: null,
  bank_name: "Example Bank",
  bank_branch_name: "Main Branch",
  bank_account_holder_name: "Test Employee",
  bank_account_number: "123456789012",
  bank_account_type: "Savings",
  bank_ifsc_code: "EXAM0000123",
  permissions: ["members.read"],
  offer_letter_available: true,
  joining_letter_available: false,
  created_at: new Date("2026-01-01T00:00:00Z"),
  updated_at: new Date("2026-01-01T00:00:00Z"),
};

const employeeInput = {
  first_name: "Test",
  last_name: "Employee",
  email: employee.email,
  password: "a1B2c3",
  mobile_number: "9000000000",
  branch_id: employee.branch_id,
  joining_date: "2026-01-01",
  department: "Operations",
  designation: "Officer",
  employment_type: "Full-time",
  permissions: employee.permissions,
};

const employeeSummary: EmployeeSummary = {
  id: employee.id,
  employee_number: employee.employee_number,
  first_name: employee.first_name,
  last_name: employee.last_name,
  email: employee.email,
  mobile_number: employee.mobile_number,
  branch_id: employee.branch_id,
  branch_name: employee.branch_name,
  joining_date: employee.joining_date,
  department: employee.department,
  designation: employee.designation,
  status: employee.status,
  offer_letter_available: true,
  joining_letter_available: false,
  created_at: employee.created_at,
  updated_at: employee.updated_at,
};

function sessionCookie(response: {
  headers: Record<string, string | string[] | undefined>;
}): string {
  const cookie = response.headers["set-cookie"];
  return Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? "");
}

describe("Employee management", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    app.post("/__tests__/admin-session", async (req, reply) => {
      req.session.userId = "00000000-0000-4000-8000-000000000001";
      req.session.role = "admin";
      return reply.send({ message: "Test session created" });
    });
    app.post("/__tests__/employee-session", async (req, reply) => {
      req.session.userId = employee.id;
      req.session.role = "employee";
      return reply.send({ message: "Test session created" });
    });
    app.get(
      "/__tests__/member-read",
      { preHandler: requirePermission("members.read") },
      async (_req, reply) => reply.send({ allowed: true }),
    );
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("publishes employee endpoints and permission choices in Swagger", async () => {
    const specification = app.swagger();
    expect(specification.tags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Employee management" }),
      ]),
    );
    expect(specification.paths?.["/api/employees"]?.post?.summary).toBe(
      "Create an employee",
    );
    expect(specification.paths?.["/api/employees/{id}"]?.patch?.summary).toBe(
      "Update an employee",
    );
    const createOperation = JSON.stringify(
      specification.paths?.["/api/employees"]?.post ?? {},
    );
    const employeeProfileOperation = JSON.stringify(
      specification.paths?.["/api/employees/{id}"]?.get ?? {},
    );
    const updateOperation = JSON.stringify(
      specification.paths?.["/api/employees/{id}"]?.patch ?? {},
    );
    expect(createOperation).toContain("members.read");
    expect(createOperation).toContain("member_files.upload");
    for (const operation of [createOperation, employeeProfileOperation, updateOperation]) {
      expect(operation).toContain("bank_account_number");
      expect(operation).toContain("Encrypted at rest.");
      expect(operation).toContain("MEMBER_DATA_ENCRYPTION_KEY");
    }
  });

  it("allows only admins to create employees", async () => {
    const unauthorized = await request(app.server)
      .post("/api/employees")
      .send(employeeInput);
    expect(unauthorized.status).toBe(401);

    const employeeSession = await request(app.server)
      .post("/__tests__/employee-session")
      .send();
    const denied = await request(app.server)
      .post("/api/employees")
      .set("Cookie", sessionCookie(employeeSession))
      .send(employeeInput);
    expect(denied.status).toBe(403);
  });

  it("requires module, branch-read, and permission-management grants to create employees", async () => {
    const permissionResults = [
      { rows: [{}], rowCount: 1 },
      { rows: [{}], rowCount: 1 },
      { rows: [], rowCount: 0 },
      { rows: [{}], rowCount: 1 },
      { rows: [{}], rowCount: 1 },
      { rows: [{}], rowCount: 1 },
    ];
    const query = spyOnPoolQueryPreservingSessions(() => permissionResults.shift());
    const create = vi
      .spyOn(EmployeeRepository, "create")
      .mockResolvedValue(employee);
    try {
      const session = await request(app.server)
        .post("/__tests__/employee-session")
        .send();
      const cookie = sessionCookie(session);

      const denied = await request(app.server)
        .post("/api/employees")
        .set("Cookie", cookie)
        .send(employeeInput);
      expect(denied.status).toBe(403);
      expect(create).not.toHaveBeenCalled();

      const allowed = await request(app.server)
        .post("/api/employees")
        .set("Cookie", cookie)
        .send(employeeInput);
      expect(allowed.status).toBe(201);
      expect(create).toHaveBeenCalledOnce();
    } finally {
      query.mockRestore();
      create.mockRestore();
    }
  });

  it("returns created employee details without exposing the password", async () => {
    const create = vi
      .spyOn(EmployeeRepository, "create")
      .mockResolvedValue(employee);
    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const response = await request(app.server)
        .post("/api/employees")
        .set("Cookie", sessionCookie(session))
        .send(employeeInput);

      expect(response.status).toBe(201);
      expect(response.body.employee).toMatchObject({
        id: employee.id,
        email: employee.email,
        permissions: employee.permissions,
      });

      expect(response.body.employee).not.toHaveProperty("password");
      expect(response.body.employee).not.toHaveProperty("password_hash");
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          first_name: "Test",
          branch_id: employee.branch_id,
          permissions: ["members.read"],
        }),
        "00000000-0000-4000-8000-000000000001",
      );
    } finally {
      create.mockRestore();
    }
  });

  it("accepts 4-6 character initial passwords and rejects shorter or longer values", async () => {
    const create = vi
      .spyOn(EmployeeRepository, "create")
      .mockResolvedValue(employee);
    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const cookie = sessionCookie(session);
      const valid = await request(app.server)
        .post("/api/employees")
        .set("Cookie", cookie)
        .send({ ...employeeInput, password: "a1B2" });
      expect(valid.status).toBe(201);

      for (const password of ["a1B", "a1B2c3d"]) {
        const invalid = await request(app.server)
          .post("/api/employees")
          .set("Cookie", cookie)
          .send({ ...employeeInput, password });
        expect(invalid.status).toBe(400);
      }
      expect(create).toHaveBeenCalledTimes(1);
    } finally {
      create.mockRestore();
    }
  });

  it("reports failed HR generation instead of returning a successful employee create", async () => {
    const create = vi
      .spyOn(EmployeeRepository, "create")
      .mockRejectedValue(
        new HrTemplateStorageError(
          "Employee changes were rolled back because HR documents could not be generated.",
          503,
        ),
      );
    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const response = await request(app.server)
        .post("/api/employees")
        .set("Cookie", sessionCookie(session))
        .send(employeeInput);

      expect(response.status).toBe(503);
      expect(response.body.error).toContain("Employee changes were rolled back");
    } finally {
      create.mockRestore();
    }
  });

  it("returns a lightweight directory and loads the full profile on demand", async () => {
    const list = vi
      .spyOn(EmployeeRepository, "findPage")
      .mockResolvedValue([employeeSummary]);
    const find = vi
      .spyOn(EmployeeRepository, "findById")
      .mockResolvedValue(employee);
    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const directory = await request(app.server)
        .get("/api/employees")
        .set("Cookie", sessionCookie(session));
      expect(directory.status).toBe(200);
      expect(directory.body.data[0]).toMatchObject({
        employee_number: employee.employee_number,
        branch_name: "Main Branch",
        offer_letter_available: true,
        joining_letter_available: false,
      });
      expect(directory.body.data[0]).not.toHaveProperty("permissions");
      expect(directory.body.data[0]).not.toHaveProperty("present_address");
      expect(directory.body.data[0]).not.toHaveProperty("bank_account_number");

      const profile = await request(app.server)
        .get(`/api/employees/${employee.id}`)
        .set("Cookie", sessionCookie(session));
      expect(profile.status).toBe(200);
      expect(profile.body.employee).toMatchObject({
        first_name: "Test",
        permissions: ["members.read"],
        bank_account_number: "123456789012",
      });
      expect(list).toHaveBeenCalledOnce();
      expect(find).toHaveBeenCalledWith(employee.id);
    } finally {
      list.mockRestore();
      find.mockRestore();
    }
  });

  it("updates profile, permissions and status and deactivates without deleting", async () => {
    const update = vi
      .spyOn(EmployeeRepository, "update")
      .mockResolvedValue({ ...employee, status: "inactive" });
    const deactivate = vi
      .spyOn(EmployeeRepository, "deactivate")
      .mockResolvedValue(true);
    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const response = await request(app.server)
        .patch(`/api/employees/${employee.id}`)
        .set("Cookie", sessionCookie(session))
        .send({
          department: "Credit",
          status: "inactive",
          permissions: [],
          bank_account_number: "999999999999",
        });
      expect(response.status).toBe(200);
      expect(response.body.employee.status).toBe("inactive");
      expect(update).toHaveBeenCalledWith(
        employee.id,
        {
          department: "Credit",
          status: "inactive",
          permissions: [],
          bank_account_number: "999999999999",
        },
        "00000000-0000-4000-8000-000000000001",
      );

      const deleted = await request(app.server)
        .delete(`/api/employees/${employee.id}`)
        .set("Cookie", sessionCookie(session));
      expect(deleted.status).toBe(204);
      expect(deactivate).toHaveBeenCalledWith(
        employee.id,
        "00000000-0000-4000-8000-000000000001",
      );
    } finally {
      update.mockRestore();
      deactivate.mockRestore();
    }
  });

  it("checks employee permissions against current database grants", async () => {
    let hasPermission = true;
    const query = spyOnPoolQueryPreservingSessions(() => ({
      rows: hasPermission ? [{}] : [],
      rowCount: hasPermission ? 1 : 0,
    }));
    try {
      const session = await request(app.server)
        .post("/__tests__/employee-session")
        .send();
      const allowed = await request(app.server)
        .get("/__tests__/member-read")
        .set("Cookie", sessionCookie(session));
      expect(allowed.status).toBe(200);

      hasPermission = false;
      const denied = await request(app.server)
        .get("/__tests__/member-read")
        .set("Cookie", sessionCookie(session));
      expect(denied.status).toBe(403);
    } finally {
      query.mockRestore();
    }
  });
});
