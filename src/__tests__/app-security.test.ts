import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";

describe("application security boundaries", () => {
  let app: FastifyInstance;
  const previousCorsOrigins = process.env.CORS_ALLOWED_ORIGINS;

  beforeAll(async () => {
    process.env.CORS_ALLOWED_ORIGINS = "http://localhost:5173";
    app = await buildApp();
    app.post("/__tests__/member-session", async (request, reply) => {
      request.session.userId = "member-id";
      request.session.role = "member";
      return reply.send({ ok: true });
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    if (previousCorsOrigins === undefined) delete process.env.CORS_ALLOWED_ORIGINS;
    else process.env.CORS_ALLOWED_ORIGINS = previousCorsOrigins;
  });

  it("rejects cross-origin state-changing requests", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "https://attacker.example" },
      payload: {},
    });

    expect(response.statusCode).toBe(403);
  });

  it("allows the configured application origin to use credentialed API requests", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { origin: "http://localhost:5173" },
    });

    expect(response.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("allows state-changing requests from an explicitly configured cross-site frontend", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/__tests__/member-session",
      headers: {
        origin: "http://localhost:5173",
        "sec-fetch-site": "cross-site",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
  });

  it("keeps a session available to another API instance", async () => {
    const session = await app.inject({
      method: "POST",
      url: "/__tests__/member-session",
    });
    const setCookie = session.headers["set-cookie"];
    const cookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    expect(cookie).toBeDefined();

    const secondApp = await buildApp();
    secondApp.get("/__tests__/session-state", async request => ({
      userId: request.session.userId ?? null,
    }));
    await secondApp.ready();
    try {
      const response = await secondApp.inject({
        method: "GET",
        url: "/__tests__/session-state",
        headers: { cookie: cookie?.split(";")[0] ?? "" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ userId: "member-id" });
    } finally {
      await secondApp.close();
    }
  });

  it("requires an explicit trusted-origin list in production", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousCorsOrigins = process.env.CORS_ALLOWED_ORIGINS;
    process.env.NODE_ENV = "production";
    process.env.CORS_ALLOWED_ORIGINS = "";
    try {
      await expect(buildApp()).rejects.toThrow(
        "CORS_ALLOWED_ORIGINS must contain the trusted frontend origins in production.",
      );
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousCorsOrigins === undefined) delete process.env.CORS_ALLOWED_ORIGINS;
      else process.env.CORS_ALLOWED_ORIGINS = previousCorsOrigins;
    }
  });

  it("requires a stable session secret in production", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousCorsOrigins = process.env.CORS_ALLOWED_ORIGINS;
    const previousSessionSecret = process.env.SESSION_SECRET;
    process.env.NODE_ENV = "production";
    process.env.CORS_ALLOWED_ORIGINS = "https://app.example.test";
    delete process.env.SESSION_SECRET;
    try {
      await expect(buildApp()).rejects.toThrow(
        "SESSION_SECRET must be configured in production.",
      );
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousCorsOrigins === undefined) delete process.env.CORS_ALLOWED_ORIGINS;
      else process.env.CORS_ALLOWED_ORIGINS = previousCorsOrigins;
      if (previousSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = previousSessionSecret;
    }
  });

  it("does not expose organization-wide dashboard summaries to members", async () => {
    const session = await app.inject({
      method: "POST",
      url: "/__tests__/member-session",
    });
    const setCookie = session.headers["set-cookie"];
    const cookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    expect(cookie).toBeDefined();

    const response = await app.inject({
      method: "GET",
      url: "/api/dashboard-summary",
      headers: { cookie: cookie?.split(";")[0] ?? "" },
    });

    expect(response.statusCode).toBe(403);
  });
});
