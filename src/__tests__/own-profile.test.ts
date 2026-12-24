import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authRoutes } from "../modules/auth/auth.routes";
import * as storage from "../modules/member-management/member-file-storage";
import { pool } from "../shared/database/pool";

async function getProfile(role?: string, path = "/auth/profile") {
  const app = Fastify();
  app.addHook("onRequest", async (req) => {
    Object.assign(req, { session: role ? { userId: "current-user", role } : {} });
  });
  await authRoutes(app);
  try {
    return await app.inject({ method: "GET", url: `${path}?userId=someone-else` });
  } finally {
    await app.close();
  }
}

describe("Own mobile profile", () => {
  beforeEach(() => {
    vi.spyOn(pool, "query").mockImplementation(() => { throw new Error("Unexpected profile query"); });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("requires an authenticated member or employee", async () => {
    expect((await getProfile()).statusCode).toBe(401);
    expect((await getProfile("admin")).statusCode).toBe(403);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it.each(["member", "employee"])("uses only the session ID for %s details", async (role) => {
    const profile = { name: "Test User", role, profile_number: "123" };
    vi.mocked(pool.query).mockImplementationOnce(async () => ({ rows: [profile] }));
    const response = await getProfile(role);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ profile });
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining(`u.role = '${role}'`), ["current-user"]);
  });

  it.each(["member", "employee"])("returns only the signed-in %s photo link", async (role) => {
    const reference = role === "member" ? "members/images/test.jpg" : "current-user";
    const signed = { url: "https://example.com/photo", expires_in: 120 };
    vi.mocked(pool.query).mockImplementationOnce(async () => ({ rows: [{ reference }] }));
    const download = vi.spyOn(storage, "createProfilePhotoDownload").mockResolvedValue(signed);
    const response = await getProfile(role, "/auth/profile/photo");
    expect(response.statusCode).toBe(200);
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining("u.id = $1"), ["current-user"]);
    expect(download).toHaveBeenCalledWith(role, reference);
    expect(response.json()).toEqual(signed);
    expect(response.headers["cache-control"]).toContain("no-store");
  });

  it("does not sign a missing photo or serve a signed-out account", async () => {
    const download = vi.spyOn(storage, "createProfilePhotoDownload").mockResolvedValue(null);
    expect((await getProfile(undefined, "/auth/profile/photo")).statusCode).toBe(401);
    expect((await getProfile("admin", "/auth/profile/photo")).statusCode).toBe(403);
    expect(pool.query).not.toHaveBeenCalled();
    vi.mocked(pool.query).mockImplementationOnce(async () => ({ rows: [{ reference: null }] }));
    expect((await getProfile("member", "/auth/profile/photo")).json()).toEqual({ url: null });
    expect(download).not.toHaveBeenCalled();
  });

  it("rejects stale sessions when no active profile matches", async () => {
    vi.mocked(pool.query).mockImplementationOnce(async () => ({ rows: [] }));
    expect((await getProfile("employee")).statusCode).toBe(401);
  });
});
