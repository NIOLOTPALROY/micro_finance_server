import "dotenv/config";
import fastify from "fastify";
import fastifyMultipart from "@fastify/multipart";
import fastifySession from "@fastify/session";
import fastifyCookie from "@fastify/cookie";
import fastifyCors from "@fastify/cors";
import { registerAuthModule } from "./modules/auth";
import { registerHealthModule } from "./modules/health";
import { registerEmployeeManagementModule } from "./modules/employee-management";
import { registerHrManagementModule } from "./modules/hr-management";
import { registerBranchManagementModule } from "./modules/branch-management/index.js";
import { registerMemberManagementModule } from "./modules/member-management";
import { registerMemberAssessmentModule } from "./modules/member-assessment";
import { personalLoanApplicationRoutes } from "./modules/personal-loan-management";
import { dashboardRoutes } from "./modules/dashboard/dashboard.routes";
import { registerExpenseManagementModule } from "./modules/expense-management";
import { registerCompanyManagementModule } from "./modules/company-management";
import { registerReportsModule } from "./modules/reports";
import { groupLoanRoutes } from "./modules/group-loan-management/group-loan.routes";
import { termDepositRoutes } from "./modules/term-deposit-management";
import { createPostgresSessionStore } from "./shared/database/postgres-session-store";
import { registerSwagger } from "./shared/plugins/swagger";

// Extend Fastify session with custom properties
declare module "@fastify/session" {
    interface FastifySessionObject {
        userId?: string;
        email?: string;
        name?: string;
        role?: string;
        agentLogin?: boolean;
    }
}

export async function buildApp() {
    const isProduction = process.env.NODE_ENV === "production";
    const configuredSessionSecret = process.env.SESSION_SECRET?.trim();
    if (isProduction && !configuredSessionSecret) {
        throw new Error("SESSION_SECRET must be configured in production.");
    }
    if (configuredSessionSecret && configuredSessionSecret.length < 32) {
        throw new Error("SESSION_SECRET must contain at least 32 characters.");
    }
    const allowedOrigins = new Set(
        (process.env.CORS_ALLOWED_ORIGINS
            ?? (isProduction ? "" : "http://localhost:5173,http://127.0.0.1:5173"))
            .split(",")
            .map((origin) => origin.trim())
            .filter(Boolean),
    );
    if (isProduction && allowedOrigins.size === 0) {
        throw new Error("CORS_ALLOWED_ORIGINS must contain the trusted frontend origins in production.");
    }
    const app = fastify({
        // PostgreSQL error details can contain the entire rejected row.
        logger: { redact: ["err.detail"] },
        trustProxy: true,
        requestTimeout: 10_000,
        keepAliveTimeout: 5_000,
    });
    const sessionStore = createPostgresSessionStore((error) => {
        app.log.error({ err: error }, "Failed to prune expired sessions");
    });
    app.addHook("onClose", async () => {
        sessionStore.close();
    });

    await app.register(fastifyCors, {
        origin: (origin, callback) => {
            callback(null, origin !== undefined && allowedOrigins.has(origin));
        },
        credentials: true,
        methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    });

    app.addHook("onRequest", async (request, reply) => {
        if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
        const origin = request.headers.origin;
        const fetchSite = request.headers["sec-fetch-site"];
        if (
            (origin !== undefined && !allowedOrigins.has(origin))
            || (origin === undefined && fetchSite === "cross-site")
        ) {
            return reply.status(403).send({ error: "Cross-origin request is not allowed." });
        }
    });

    await app.register(fastifyMultipart, {
        limits: {
            fileSize: 20 * 1024 * 1024,
            files: 1,
            fields: 0,
            parts: 1,
        },
    });

    // Register cookie plugin (required for session)
    await app.register(fastifyCookie);

    // Sessions must be shared across API instances and survive process restarts.
    await app.register(fastifySession, {
        secret: configuredSessionSecret ?? "change-me-in-development-secret-key-min-32-chars",
        store: sessionStore,
        rolling: true,
        cookie: {
            secure: isProduction,
            httpOnly: true,
            maxAge: 24 * 60 * 60 * 1000,
            path: "/",
            sameSite: isProduction ? "none" : "lax",
        },
        saveUninitialized: false,
    });

    // Register Swagger (OpenAPI docs)
    await registerSwagger(app);

    await app.register(
        async (api) => {
            await registerAuthModule(api);
            await registerHealthModule(api);
            await registerMemberManagementModule(api);
            await registerMemberAssessmentModule(api);
            await registerEmployeeManagementModule(api);
            await registerHrManagementModule(api);
            await registerBranchManagementModule(api);
            await personalLoanApplicationRoutes(api);
            await dashboardRoutes(api);
            await registerExpenseManagementModule(api);
            await registerCompanyManagementModule(api);
            await registerReportsModule(api);
            await api.register(groupLoanRoutes);
            await api.register(termDepositRoutes);
        },
        { prefix: "/api" },
    );

    return app;
}

