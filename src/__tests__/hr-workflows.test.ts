import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";
import { HrRepository } from "../modules/hr-management/hr.repository";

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
