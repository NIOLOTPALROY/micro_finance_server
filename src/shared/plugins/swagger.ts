import type { FastifyInstance } from "fastify";
import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";

export async function registerSwagger(app: FastifyInstance): Promise<void> {
  await app.register(fastifySwagger, {
    transform: ({ schema, url }) => url.endsWith("/disbursement-proof/upload-image")
      ? {
          schema: {
            ...schema,
            consumes: ["multipart/form-data"],
            body: {
              type: "object",
              required: ["file"],
              properties: {
                file: { type: "string", contentEncoding: "binary" },
              },
            },
          },
          url,
        }
      : { schema, url },
    openapi: {
      info: {
        title: "Micro Finance API",
        description:
          "Cookie-session API for microfinance operations. Admin endpoints manage branches, employees, and HR workflows; authenticated users access member and loan operations.",
        version: "1.0.0",
      },
      tags: [
        {
          name: "Mobile app authentication",
          description:
            "Authentication and session endpoints for mobile clients. Login with an employee account, then retain and send the HttpOnly sessionId cookie on subsequent requests; the session expires after 24 hours of inactivity.",
        },
        {
          name: "Mobile loan agent",
          description:
            "React Native employee-agent workflow: browse and inspect personal loan applications, then upload a private S3 disbursement-proof image through the authenticated API. Protected endpoints require an active employee session and the documented personal_loans permissions.",
        },
        {
          name: "Branch management",
          description:
            "Admin-managed branch records; Microfinance (MAIN) is the permanent default root.",
        },
        {
          name: "Employee management",
          description:
            "Admin-managed employee accounts and individual permission assignments.",
        },
        {
          name: "HR workflows",
          description:
            "Admin-managed offer and joining letters, attendance, leave, salary, payroll, and HR reports.",
        },
        {
          name: "Member management",
          description:
            "Member registration and private member file operations.",
        },
        {
          name: "Member assessment",
          description:
            "Credit bureau check attempts and future member assessment sections.",
        },
        {
          name: "Expenses Management",
          description:
            "Office and branch expense APIs for secure receipts, searchable registers, totals, approval decisions and workflow audit history.",
        },
        {
          name: "Company management",
          description:
            "Administrator-managed director records, capital contribution records and audited contribution verification.",
        },
        {
          name: "Reports",
          description:
            "Authenticated operational and financial reports using persisted loan, collection, branch, employee, and approved expense records.",
        },
        {
          name: "Personal loan applications",
          description:
            "Authenticated personal loan application creation, draft updates, and listing.",
        },
      ],
      components: {
        securitySchemes: {
          sessionCookie: {
            type: "apiKey",
            in: "cookie",
            name: "sessionId",
            description:
              "HttpOnly cookie returned by POST /api/auth/login. Mobile clients should use a cookie jar to retain and send it.",
          },
        },
      },
      servers: [
        {
          url: `http://localhost:${process.env.PORT ?? 3000}`,
          description: "Development server",
        },
      ],
    },
  });

  await app.register(fastifySwaggerUi, {
    routePrefix: "/api/docs",
    uiConfig: {
      docExpansion: "list",
      deepLinking: false,
    },
  });
}
