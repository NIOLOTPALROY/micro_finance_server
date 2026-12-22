import type { FastifyInstance } from "fastify";
import { requirePermission } from "../auth/auth.middleware";
import { BranchRepository } from "./branch.repository";
import {
  branchErrorResponseSchema,
  branchIdParamsSchema,
  branchItemResponseSchema,
  branchListResponseSchema,
  createBranchBodySchema,
  updateBranchBodySchema,
} from "./branch.schemas";
import { BranchManagementError } from "./branch.repository";
import type { CreateBranchInput, UpdateBranchInput } from "./branch.types";

interface BranchIdParams {
  id: string;
}

export async function branchRoutes(app: FastifyInstance): Promise<void> {
  app.post<{ Body: CreateBranchInput }>(
    "/branches",
    {
      preHandler: requirePermission("branches.create"),
      schema: {
        summary: "Create a branch",
        description:
          "Creates an active non-default branch. Branch codes are trimmed and stored in uppercase. The MAIN branch named Microfinance is the permanent default.",
        tags: ["Branch management"],
        body: createBranchBodySchema,
        response: {
          201: branchItemResponseSchema,
          400: branchErrorResponseSchema,
          409: branchErrorResponseSchema,
          401: branchErrorResponseSchema,
          403: branchErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      try {
        const branch = await BranchRepository.create(req.body);
        return reply.status(201).send({ branch });
      } catch (error) {
        if (error instanceof BranchManagementError) {
          return reply.status(error.statusCode).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.get(
    "/branches",
    {
      preHandler: requirePermission("branches.read"),
      schema: {
        summary: "List branches",
        description:
          "Returns active and inactive branches, with the permanent Microfinance root first and remaining branches sorted by name.",
        tags: ["Branch management"],
        response: {
          200: branchListResponseSchema,
          401: branchErrorResponseSchema,
          403: branchErrorResponseSchema,
        },
      },
    },
    async () => ({ data: await BranchRepository.findPage() }),
  );

  app.get<{ Params: BranchIdParams }>(
    "/branches/:id",
    {
      preHandler: requirePermission("branches.read"),
      schema: {
        summary: "Get a branch",
        description: "Returns one branch by its UUID, including its active and default state.",
        tags: ["Branch management"],
        params: branchIdParamsSchema,
        response: {
          200: branchItemResponseSchema,
          400: branchErrorResponseSchema,
          404: branchErrorResponseSchema,
          401: branchErrorResponseSchema,
          403: branchErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      const branch = await BranchRepository.findById(req.params.id);
      if (!branch) {
        return reply.status(404).send({ error: "Branch not found" });
      }
      return reply.send({ branch });
    },
  );

  app.patch<{ Params: BranchIdParams; Body: UpdateBranchInput }>(
    "/branches/:id",
    {
      preHandler: requirePermission("branches.update"),
      schema: {
        summary: "Update a branch",
        description:
          "Updates a non-root branch's details or active status. The permanent Microfinance root branch cannot be renamed or deactivated, and the default cannot be moved.",
        tags: ["Branch management"],
        params: branchIdParamsSchema,
        body: updateBranchBodySchema,
        response: {
          200: branchItemResponseSchema,
          400: branchErrorResponseSchema,
          404: branchErrorResponseSchema,
          409: branchErrorResponseSchema,
          401: branchErrorResponseSchema,
          403: branchErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      try {
        const branch = await BranchRepository.update(req.params.id, req.body);
        if (!branch) {
          return reply.status(404).send({ error: "Branch not found" });
        }
        return reply.send({ branch });
      } catch (error) {
        if (error instanceof BranchManagementError) {
          return reply.status(error.statusCode).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.delete<{ Params: BranchIdParams }>(
    "/branches/:id",
    {
      preHandler: requirePermission("branches.deactivate"),
      schema: {
        summary: "Delete (deactivate) a branch",
        description:
          "Soft-deletes a non-root branch by setting is_active to false. Existing member, employee, and historical record references are retained; inactive branches cannot be assigned to new records. The permanent Microfinance root branch cannot be deactivated. Reactivate other branches with PATCH /branches/{id} and is_active=true.",
        tags: ["Branch management"],
        params: branchIdParamsSchema,
        response: {
          204: { type: "null", description: "Branch deactivated." },
          400: branchErrorResponseSchema,
          404: branchErrorResponseSchema,
          409: branchErrorResponseSchema,
          401: branchErrorResponseSchema,
          403: branchErrorResponseSchema,
        },
      },
    },
    async (req, reply) => {
      try {
        const deactivated = await BranchRepository.deactivate(req.params.id);
        if (!deactivated) {
          return reply.status(404).send({ error: "Branch not found" });
        }
        return reply.status(204).send();
      } catch (error) {
        if (error instanceof BranchManagementError) {
          return reply.status(error.statusCode).send({ error: error.message });
        }
        throw error;
      }
    },
  );
}
