import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requirePermission } from "../auth/auth.middleware";
import { ReportQueryError, ReportsRepository } from "./reports.repository";
import type { ReportQuery } from "./reports.types";

const errorSchema = {
  type: "object",
  required: ["error"],
  properties: { error: { type: "string" } },
} as const;

const reportResponseSchema = {
  type: "object",
  required: ["summary", "data", "pagination"],
  properties: {
    summary: { type: "object", additionalProperties: { type: ["string", "number"] } },
    data: {
      type: "array",
      items: { type: "object", additionalProperties: { type: ["string", "number"] } },
    },
    pagination: {
      type: "object",
      required: ["page", "limit", "total"],
      properties: {
        page: { type: "integer" },
        limit: { type: "integer" },
        total: { type: "integer" },
      },
    },
  },
} as const;

const reportQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    from: { type: "string", format: "date" },
    to: { type: "string", format: "date" },
    branchId: { type: "string", format: "uuid" },
    employeeId: { type: "string", format: "uuid" },
    loanType: { type: "string", enum: ["Personal", "Group"] },
    groupBy: { type: "string", enum: ["daily", "monthly"] },
    page: { type: "integer", minimum: 1, default: 1 },
    limit: { type: "integer", enum: [10, 25, 50], default: 10 },
    sortBy: { type: "string", maxLength: 80 },
    sortOrder: { type: "string", enum: ["asc", "desc"], default: "desc" },
    search: { type: "string", maxLength: 120 },
  },
} as const;

const endpoints: Array<{ id: string; path: string; expenseData?: boolean }> = [
  { id: "loan-disbursement", path: "/reports/loans/disbursement" },
  { id: "active-closed-loans", path: "/reports/loans/portfolio" },
  { id: "loan-application-status", path: "/reports/loans/applications/status" },
  { id: "personal-group-summary", path: "/reports/loans/type-summary" },
  { id: "outstanding-principal-interest", path: "/reports/loans/outstanding" },
  { id: "daily-collection", path: "/reports/collection/daily" },
  { id: "due-upcoming-emi", path: "/reports/collection/emi-schedule" },
  { id: "overdue-defaulters", path: "/reports/collection/overdue" },
  { id: "collection-efficiency", path: "/reports/collection/efficiency" },
  { id: "branch-performance", path: "/reports/branches/performance" },
  { id: "employee-performance", path: "/reports/employees/performance" },
  { id: "income-report", path: "/reports/financial/income" },
  { id: "cash-book", path: "/reports/financial/cash-book", expenseData: true },
  { id: "profit-loss", path: "/reports/financial/profit-loss", expenseData: true },
];

async function requireAllPermissions(
  request: FastifyRequest,
  reply: FastifyReply,
  permissions: string[],
): Promise<void> {
  for (const permission of permissions) {
    await requirePermission(permission)(request, reply);
    if (reply.sent) return;
  }
}

function sendReportError(error: unknown, reply: FastifyReply): unknown {
  if (error instanceof ReportQueryError) {
    return reply.status(error.statusCode).send({ error: error.message });
  }
  throw error;
}

export async function reportsRoutes(app: FastifyInstance): Promise<void> {
  app.get("/reports/filter-options", {
    preHandler: requirePermission("personal_loans.read"),
    schema: {
      summary: "List branch and employee report filters",
      tags: ["Reports"],
      security: [{ sessionCookie: [] }],
    },
  }, async () => ReportsRepository.filterOptions());

  for (const endpoint of endpoints) {
    app.get<{ Querystring: ReportQuery }>(
      endpoint.path,
      {
        preHandler: (request, reply) => requireAllPermissions(
          request,
          reply,
          endpoint.expenseData
            ? ["personal_loans.read", "expenses.read"]
            : ["personal_loans.read"],
        ),
        schema: {
          summary: `Run ${endpoint.id.replaceAll("-", " ")} report`,
          description:
            "Returns filtered, paginated report rows and a summary calculated from persisted backend records. Metrics unavailable in the source schema are explicitly returned as Not recorded.",
          tags: ["Reports"],
          security: [{ sessionCookie: [] }],
          querystring: reportQuerySchema,
          response: {
            200: reportResponseSchema,
            400: errorSchema,
            401: errorSchema,
            403: errorSchema,
            404: errorSchema,
          },
        },
      },
      async (request, reply) => {
        try {
          return await ReportsRepository.getReport(endpoint.id, request.query);
        } catch (error) {
          return sendReportError(error, reply);
        }
      },
    );
  }
}
