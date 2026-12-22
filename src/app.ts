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
import { registerSwagger } from "./shared/plugins/swagger";

// Extend Fastify session with custom properties
declare module "@fastify/session" {
    interface FastifySessionObject {
        userId?: string;
        email?: string;
        name?: string;
        role?: string;
    }
}

export async function buildApp() {
    const isProduction = process.env.NODE_ENV === "production";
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
        logger: true,
        trustProxy: true,
        requestTimeout: 10_000,
        keepAliveTimeout: 5_000,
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
            fileSize: 10 * 1024 * 1024,
            files: 1,
            fields: 0,
            parts: 1,
        },
    });

    // Register cookie plugin (required for session)
    await app.register(fastifyCookie);

    // Register session plugin with encrypted cookie storage
    // Session data is stored in the cookie (signed/encrypted by Fastify)
    // No external session store needed - scales well for most use cases
    await app.register(fastifySession, {
        secret:
            process.env.SESSION_SECRET ??
            "change-me-in-production-secret-key-min-32-chars",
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

