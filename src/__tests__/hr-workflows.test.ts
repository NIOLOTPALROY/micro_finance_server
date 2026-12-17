import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";
import { HrRepository } from "../modules/hr-management/hr.repository";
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
