import type { FastifyInstance } from "fastify";
import { requirePermission } from "../auth/auth.middleware";
import { EmployeeRepository } from "./employee.repository";
import { EmployeeBankEncryptionConfigurationError } from "./employee-bank-data";
import {
  createHrDocumentDownload,
  employeeDocumentKey,
  HrTemplateStorageError,
  type HrDocumentType,
} from "../hr-management/hr-template-storage";
import {
  createEmployeeBodySchema,
  employeeIdParamsSchema,
  employeeItemResponseSchema,
  employeeListResponseSchema,
  updateEmployeeBodySchema,
} from "./employee.schemas";
import type {
  CreateEmployeeInput,
  UpdateEmployeeInput,
} from "./employee.types";

interface EmployeeIdParams {
  id: string;
}

interface EmployeeDocumentParams extends EmployeeIdParams {
  type: HrDocumentType;
}

const employeeDocumentParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id", "type"],
  properties: {
    id: { type: "string", format: "uuid" },
    type: { type: "string", enum: ["offer", "joining"] },
  },
} as const;

const errorResponseSchema = {
  type: "object",
  required: ["error"],
  properties: { error: { type: "string" } },
} as const;

function postgresErrorCode(error: unknown): string | undefined {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return undefined;
}

function sendEmployeeWriteError(
  error: unknown,
  reply: { status: (code: number) => { send: (body: { error: string }) => unknown } },
): unknown {
  const code = postgresErrorCode(error);
  if (code === "23505") {
    return reply.status(409).send({ error: "An employee with this email already exists." });
  }
  if (code === "23503") {
    return reply
      .status(400)
      .send({ error: "The selected branch or account is no longer available." });
  }
  if (error instanceof HrTemplateStorageError) {
    return reply.status(error.statusCode).send({ error: error.message });
  }
  if (
    error instanceof Error &&
    "statusCode" in error &&
    typeof error.statusCode === "number"
  ) {
    return reply.status(error.statusCode).send({ error: error.message });
  }
  throw error;
}

export async function employeeRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: CreateEmployeeInput }>(
    "/employees",
    {
      preHandler: requirePermission("employees.create"),
      schema: {
        summary: "Create an employee",
        description:
          "Creates an active employee login, profile, branch assignment, selected permissions, and optional bank details. Bank details are encrypted at rest; MEMBER_DATA_ENCRYPTION_KEY must be configured when bank details are provided.",
        tags: ["Employee management"],
        body: createEmployeeBodySchema,
        response: {
          201: employeeItemResponseSchema,
          400: {
            type: "object",
            required: ["error"],
            properties: { error: { type: "string" } },
          },
          409: {
            type: "object",
            required: ["error"],
            properties: { error: { type: "string" } },
          },
          503: errorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      await requirePermission("branches.read")(req, reply);
      if (reply.sent) return;
      await requirePermission("employees.permissions.manage")(req, reply);
      if (reply.sent) return;
      const actorId = req.session.userId;
      if (!actorId) {
        return reply.status(401).send({ error: "Not authenticated" });
      }

      try {
        const employee = await EmployeeRepository.create(req.body, actorId);
        return reply.status(201).send({ employee });
      } catch (error) {
        return sendEmployeeWriteError(error, reply);
      }
    },
  );

  app.get(
    "/employees",
    {
      preHandler: requirePermission("employees.read"),
      schema: {
        summary: "List employees",
        description:
          "Returns lightweight employee directory records. Use GET /employees/{id} to load a full profile.",
        tags: ["Employee management"],
        response: { 200: employeeListResponseSchema },
      },
    },
    async () => ({ data: await EmployeeRepository.findPage() }),
  );

  app.get<{ Params: EmployeeIdParams }>(
    "/employees/:id",
    {
      preHandler: requirePermission("employees.read"),
      schema: {
        summary: "Get an employee",
        description:
          "Returns a full employee profile, assigned permissions, and bank details. Bank details are encrypted at rest and require MEMBER_DATA_ENCRYPTION_KEY to be configured.",
        tags: ["Employee management"],
        params: employeeIdParamsSchema,
        response: {
          200: employeeItemResponseSchema,
          404: {
            type: "object",
            required: ["error"],
            properties: { error: { type: "string" } },
          },
          503: errorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      try {
        const employee = await EmployeeRepository.findById(req.params.id);
        if (!employee) {
          return reply.status(404).send({ error: "Employee not found" });
        }
        return reply.send({ employee });
      } catch (error) {
        if (error instanceof EmployeeBankEncryptionConfigurationError) {
          return reply.status(error.statusCode).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.get<{ Params: EmployeeDocumentParams }>(
    "/employees/:id/documents/:type/download",
    {
      preHandler: [
        requirePermission("employees.read"),
        async (req, reply) => requirePermission(
          req.params.type === "offer"
            ? "hr.offer_letters.read"
            : "hr.joining_letters.read",
        )(req, reply),
      ],
      schema: {
        summary: "Download an employee HR document",
        description:
          "Returns a short-lived URL for a privately stored generated offer or joining PDF. Requires employees.read and the matching offer-letter or joining-letter read permission.",
        tags: ["Employee management"],
        params: employeeDocumentParamsSchema,
        response: {
          200: {
            type: "object",
            required: ["url", "expires_in"],
            properties: {
              url: { type: "string", format: "uri" },
              expires_in: { type: "integer" },
            },
          },
          404: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      try {
        const key = await employeeDocumentKey(req.params.id, req.params.type);
        if (!key) {
          return reply.status(404).send({ error: "Generated employee document is not available." });
        }
        return await createHrDocumentDownload(req.params.type, key);
      } catch (error) {
        if (error instanceof HrTemplateStorageError) {
          return reply.status(error.statusCode).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.patch<{ Params: EmployeeIdParams; Body: UpdateEmployeeInput }>(
    "/employees/:id",
    {
      preHandler: requirePermission("employees.update"),
      schema: {
        summary: "Update an employee",
        description:
          "Updates profile details, branch assignment, active status, password, and/or the complete permission assignment. Bank details may be updated or cleared with null values; they are encrypted at rest and require MEMBER_DATA_ENCRYPTION_KEY to be configured.",
        tags: ["Employee management"],
        params: employeeIdParamsSchema,
        body: updateEmployeeBodySchema,
        response: {
          200: employeeItemResponseSchema,
          400: {
            type: "object",
            required: ["error"],
            properties: { error: { type: "string" } },
          },
          409: {
            type: "object",
            required: ["error"],
            properties: { error: { type: "string" } },
          },
          404: {
            type: "object",
            required: ["error"],
            properties: { error: { type: "string" } },
          },
          503: errorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      if (req.body.branch_id !== undefined) {
        await requirePermission("branches.read")(req, reply);
        if (reply.sent) return;
      }
      if (req.body.permissions !== undefined) {
        await requirePermission("employees.permissions.manage")(req, reply);
        if (reply.sent) return;
      }
      if (req.body.status !== undefined) {
        await requirePermission("employees.status.manage")(req, reply);
        if (reply.sent) return;
      }
      const actorId = req.session.userId;
      if (!actorId) {
        return reply.status(401).send({ error: "Not authenticated" });
      }
      try {
        const employee = await EmployeeRepository.update(
          req.params.id,
          req.body,
          actorId,
        );
        if (!employee) {
          return reply.status(404).send({ error: "Employee not found" });
        }
        return reply.send({ employee });
      } catch (error) {
        return sendEmployeeWriteError(error, reply);
      }
    },
  );

  app.delete<{ Params: EmployeeIdParams }>(
    "/employees/:id",
    {
      preHandler: requirePermission("employees.deactivate"),
      schema: {
        summary: "Deactivate an employee",
        description:
          "Disables the employee login without deleting the employee or permission history.",
        tags: ["Employee management"],
        params: employeeIdParamsSchema,
        response: {
          204: { type: "null", description: "Employee deactivated." },
          404: {
            type: "object",
            required: ["error"],
            properties: { error: { type: "string" } },
          },
        },
      },
    },
    async (req, reply) => {
      const actorId = req.session.userId;
      if (!actorId) {
        return reply.status(401).send({ error: "Not authenticated" });
      }
      const deactivated = await EmployeeRepository.deactivate(
        req.params.id,
        actorId,
      );
      if (!deactivated) {
        return reply
          .status(404)
          .send({ error: "Employee not found or already inactive" });
      }
      return reply.status(204).send();
    },
  );
}
