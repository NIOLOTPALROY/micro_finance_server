import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";
import { HrRepository } from "../modules/hr-management/hr.repository";
import { pool } from "../shared/database/pool";
import * as HrTemplateStorage from "../modules/hr-management/hr-template-storage";

const employeeId = "00000000-0000-4000-8000-000000000003";

function sessionCookie(response: {
  headers: Record<string, string | string[] | undefined>;
}): string {
  const cookie = response.headers["set-cookie"];
  return Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? "");
}

describe("HR workflows", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    app.post("/__tests__/admin-session", async (req, reply) => {
      req.session.userId = "00000000-0000-4000-8000-000000000001";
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

  it("publishes HR workflow endpoints in Swagger", () => {
    const specification = app.swagger();
    expect(specification.tags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "HR workflows" }),
      ]),
    );
    expect(specification.paths?.["/api/hr/offer-letters"]?.post?.summary).toBe(
      "Create an offer letter",
    );
    expect(specification.paths?.["/api/hr/attendance"]?.put?.summary).toBe(
      "Mark or update employee attendance",
    );
    expect(
      specification.paths?.["/api/hr/salary-slips/generate"]?.post?.summary,
    ).toBe("Generate monthly salary slips");
    expect(specification.paths?.["/api/hr/reports"]?.get?.summary).toBe(
      "Get monthly HR report",
    );
    expect(specification.paths?.["/api/hr/templates"]?.get?.summary).toBe(
      "List HR document templates",
    );
    expect(specification.paths?.["/api/hr/templates/upload"]?.post?.summary).toBe(
      "Create a private HR template upload",
    );
    const templateContract = JSON.stringify(
      specification.paths?.["/api/hr/templates"]?.post ?? {},
    );
    expect(templateContract).toContain("basic_salary");
    expect(templateContract).toContain("monthly_salary");
  });

  it("restricts the HR data endpoints to administrators", async () => {
    const unauthenticated = await request(app.server).get("/api/hr/offer-letters");
    expect(unauthenticated.status).toBe(401);

    const employeeSession = await request(app.server)
      .post("/__tests__/employee-session")
      .send();
    const forbidden = await request(app.server)
      .get("/api/hr/offer-letters")
      .set("Cookie", sessionCookie(employeeSession));
    expect(forbidden.status).toBe(403);
  });

  it("returns the stored offer-letter list for administrators", async () => {
    const list = vi.spyOn(HrRepository, "listOfferLetters").mockResolvedValue([]);
    const session = await request(app.server).post("/__tests__/admin-session").send();
    const response = await request(app.server)
      .get("/api/hr/offer-letters")
      .set("Cookie", sessionCookie(session));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: [] });
    expect(list).toHaveBeenCalledOnce();
  });

  it("returns a zero count when no payroll drafts were generated", async () => {
    vi.spyOn(HrRepository, "generateSalarySlips").mockResolvedValue({ data: [], generated_count: 0 });
    const session = await request(app.server).post("/__tests__/admin-session").send();
    const response = await request(app.server)
      .post("/api/hr/salary-slips/generate")
      .set("Cookie", sessionCookie(session))
      .send({ month: "2026-12" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: [], generated_count: 0 });
  });

  it("uses the latest salary through month end and preserves existing slips on retry", async () => {
    const client = await pool.connect();
    try {
      // Keep all writes and the subsequent register read on private temporary tables.
      await client.query(`
        CREATE TEMP TABLE users (id uuid, name text, role text, employee_status text, branch_id uuid);
        CREATE TEMP TABLE employee_profiles (employee_id uuid, employee_number text);
        CREATE TEMP TABLE branches (id uuid, name text);
        CREATE TEMP TABLE hr_attendance (employee_id uuid, status text, attendance_date date);
        CREATE TEMP TABLE hr_salary_records (LIKE public.hr_salary_records INCLUDING ALL);
        CREATE TEMP TABLE hr_salary_slips (LIKE public.hr_salary_slips INCLUDING ALL);
        SET search_path = pg_temp;
      `);
      await client.query("INSERT INTO users VALUES ($1, 'Test employee', 'employee', 'active', NULL)", [employeeId]);
      await client.query("INSERT INTO employee_profiles VALUES ($1, 'EMP-3')", [employeeId]);
      await client.query(`
        INSERT INTO hr_salary_records (employee_id, salary_method, basic_salary, effective_date, created_by)
        VALUES ($1, 'fixed_monthly', 10000, '2026-12-23', $1),
               ($1, 'fixed_monthly', 11000, '2026-12-31', $1),
               ($1, 'fixed_monthly', 12000, '2027-01-01', $1)
      `, [employeeId]);
      const query = client.query.bind(client);
      vi.spyOn(pool, "connect").mockResolvedValue({ query, release: vi.fn() } as never);
      vi.spyOn(pool, "query").mockImplementation(query);

      const first = await HrRepository.generateSalarySlips("2026-12", employeeId);
      expect(first.generated_count).toBe(1);
      expect(first.data).toMatchObject([{ basic_salary: 11000, payment_status: "draft" }]);
      const retry = await HrRepository.generateSalarySlips("2026-12", employeeId);
      expect(retry).toEqual({ data: first.data, generated_count: 0 });
    } finally {
      client.release(true);
    }
  });

  it("returns the configured status of both private PDF templates", async () => {
    const list = vi.spyOn(HrTemplateStorage, "listHrTemplates").mockResolvedValue([
      { type: "offer", file_name: "offer.pdf", updated_at: new Date(), configured: true },
      { type: "joining", file_name: null, updated_at: null, configured: false },
    ]);
    const session = await request(app.server).post("/__tests__/admin-session").send();
    const response = await request(app.server)
      .get("/api/hr/templates")
      .set("Cookie", sessionCookie(session));

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(2);
    expect(response.body.data[0]).toMatchObject({
      type: "offer",
      configured: true,
      file_name: "offer.pdf",
    });
    expect(list).toHaveBeenCalledOnce();
  });

  it("validates template upload request content type before creating an S3 upload", async () => {
    const createUpload = vi.spyOn(HrTemplateStorage, "createHrTemplateUpload");
    const session = await request(app.server).post("/__tests__/admin-session").send();
    const response = await request(app.server)
      .post("/api/hr/templates/upload")
      .set("Cookie", sessionCookie(session))
      .send({
        type: "offer",
        file_name: "offer.pdf",
        content_type: "text/plain",
        content_length: 128,
      });

    expect(response.status).toBe(400);
    expect(createUpload).not.toHaveBeenCalled();
  });

  it("rejects malformed monthly report filters before querying", async () => {
    const getReport = vi.spyOn(HrRepository, "getReport");
    const session = await request(app.server).post("/__tests__/admin-session").send();
    const response = await request(app.server)
      .get("/api/hr/reports?month=December")
      .set("Cookie", sessionCookie(session));

    expect(response.status).toBe(400);
    expect(getReport).not.toHaveBeenCalled();
  });
});
