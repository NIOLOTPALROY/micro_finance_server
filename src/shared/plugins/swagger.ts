import type { FastifyInstance } from "fastify";
import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";

export async function registerSwagger(app: FastifyInstance): Promise<void> {
  await app.register(fastifySwagger, {
    openapi: {
      info: {
        title: "Micro Finance API",
        description:
          "Cookie-session API for microfinance operations. Admin endpoints manage branches, employees, and HR workflows; authenticated users access member and loan operations.",
        version: "1.0.0",
      },
      tags: [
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
          name: "Personal loan applications",
          description:
            "Authenticated personal loan application creation, draft updates, and listing.",
        },
      ],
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
