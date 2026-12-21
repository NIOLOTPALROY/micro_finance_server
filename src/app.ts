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
    const app = fastify({
        logger: true,
        trustProxy: true,
        requestTimeout: 10_000,
        keepAliveTimeout: 5_000,
    });

    // Register CORS plugin
    await app.register(fastifyCors, {
        origin: true, // Allow all origins in development; specify frontend URL in production
        credentials: true, // Crucial for session cookies to be sent cross-origin
        methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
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
        },
        { prefix: "/api" },
    );

    return app;
}

