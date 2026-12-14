import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";
import {
  BranchManagementError,
  BranchRepository,
} from "../modules/branch-management/branch.repository";
import type { Branch } from "../modules/branch-management/branch.types";

const branch: Branch = {
  id: "00000000-0000-4000-8000-000000000003",
  code: "NORTH",
  name: "Northern Branch",
  is_default: false,
  is_active: true,
  created_at: new Date("2026-01-01T00:00:00Z"),
  updated_at: new Date("2026-01-01T00:00:00Z"),
};

function sessionCookie(response: {
  headers: Record<string, string | string[] | undefined>;
}): string {
  const cookie = response.headers["set-cookie"];
  return Array.isArray(cookie) ? (cookie[0] ?? "") : (cookie ?? "");
}

describe("Branch management", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    app.post("/__tests__/admin-session", async (req, reply) => {
      req.session.userId = "00000000-0000-4000-8000-000000000001";
      req.session.role = "admin";
      return reply.send({ message: "Test session created" });
    });
    app.post("/__tests__/member-session", async (req, reply) => {
      req.session.userId = "00000000-0000-4000-8000-000000000002";
      req.session.role = "member";
      return reply.send({ message: "Test session created" });
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("documents branch management operations in Swagger", async () => {
    const specification = app.swagger();
    expect(specification.tags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Branch management" }),
      ]),
    );
    expect(specification.paths?.["/api/branches"]?.post?.summary).toBe(
      "Create a branch",
    );
    expect(specification.paths?.["/api/branches"]?.get?.summary).toBe(
      "List branches",
    );
    expect(specification.paths?.["/api/branches/{id}"]?.get?.summary).toBe(
      "Get a branch",
    );
    expect(specification.paths?.["/api/branches/{id}"]?.patch?.summary).toBe(
      "Update a branch",
    );
    expect(
      specification.paths?.["/api/branches/{id}"]?.delete?.description,
    ).toContain("permanent Microfinance root branch cannot be deactivated");
    expect(
      specification.paths?.["/api/branches/{id}"]?.delete?.summary,
    ).toBe("Delete (deactivate) a branch");
    expect(
      specification.paths?.["/api/branches/{id}"]?.delete?.description,
    ).toContain("Existing member, employee, and historical record references are retained");
    expect(specification.paths?.["/api/branches"]?.get?.responses).toHaveProperty(
      "401",
    );
    expect(specification.paths?.["/api/branches"]?.get?.responses).toHaveProperty(
      "403",
    );
  });

  it("restricts branch administration to admins", async () => {
    const unauthenticated = await request(app.server).get("/api/branches");
    expect(unauthenticated.status).toBe(401);

    const session = await request(app.server)
      .post("/__tests__/member-session")
      .send();
    const forbidden = await request(app.server)
      .get("/api/branches")
      .set("Cookie", sessionCookie(session));
    expect(forbidden.status).toBe(403);
  });

  it("creates and deactivates branches through the admin module", async () => {
    const create = vi
      .spyOn(BranchRepository, "create")
      .mockResolvedValue(branch);
    const deactivate = vi
      .spyOn(BranchRepository, "deactivate")
      .mockResolvedValue(true);
    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const cookie = sessionCookie(session);
      const created = await request(app.server)
        .post("/api/branches")
        .set("Cookie", cookie)
        .send({ code: "north", name: "Northern Branch" });
      expect(created.status).toBe(201);
      expect(created.body.branch).toMatchObject({
        id: branch.id,
        code: branch.code,
        is_active: true,
      });

      const deleted = await request(app.server)
        .delete(`/api/branches/${branch.id}`)
        .set("Cookie", cookie);
      expect(deleted.status).toBe(204);
      expect(create).toHaveBeenCalledWith({
        code: "north",
        name: "Northern Branch",
      });
      expect(deactivate).toHaveBeenCalledWith(branch.id);
    } finally {
      create.mockRestore();
      deactivate.mockRestore();
    }
  });

  it("does not allow clients to set or move the permanent default branch", async () => {
    const create = vi.spyOn(BranchRepository, "create");
    const update = vi.spyOn(BranchRepository, "update");
    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const cookie = sessionCookie(session);

      const createDefault = await request(app.server)
        .post("/api/branches")
        .set("Cookie", cookie)
        .send({ code: "OTHER", name: "Other", is_default: true });
      expect(createDefault.status).toBe(400);

      const moveDefault = await request(app.server)
        .patch(`/api/branches/${branch.id}`)
        .set("Cookie", cookie)
        .send({ is_default: true });
      expect(moveDefault.status).toBe(400);
      expect(create).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
      update.mockRestore();
    }
  });

  it("reports a conflict when an admin tries to deactivate the default branch", async () => {
    const deactivate = vi
      .spyOn(BranchRepository, "deactivate")
      .mockRejectedValue(
        new BranchManagementError(
          "The Microfinance root branch cannot be deactivated",
          409,
        ),
      );
    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const response = await request(app.server)
        .delete(`/api/branches/${branch.id}`)
        .set("Cookie", sessionCookie(session));
      expect(response.status).toBe(409);
      expect(response.body.error).toContain(
        "Microfinance root branch cannot be deactivated",
      );
    } finally {
      deactivate.mockRestore();
    }
  });

  it("supports reactivating a previously deactivated branch", async () => {
    const activeBranch = { ...branch, is_active: true };
    const update = vi
      .spyOn(BranchRepository, "update")
      .mockResolvedValue(activeBranch);
    try {
      const session = await request(app.server)
        .post("/__tests__/admin-session")
        .send();
      const response = await request(app.server)
        .patch(`/api/branches/${branch.id}`)
        .set("Cookie", sessionCookie(session))
        .send({ is_active: true });

      expect(response.status).toBe(200);
      expect(response.body.branch.is_active).toBe(true);
      expect(update).toHaveBeenCalledWith(branch.id, { is_active: true });
    } finally {
      update.mockRestore();
    }
  });
});
