import type { FastifyInstance } from "fastify";
import { requirePermission } from "../auth/auth.middleware";
import { CompanyManagementError, CompanyRepository } from "./company.repository";
import type {
  CapitalContributionInput,
  CompanyDirectorInput,
  CompanyDirectorUpdate,
  ContributionVerificationInput,
} from "./company.types";

const errorSchema = {
  type: "object",
  required: ["error"],
  properties: { error: { type: "string" } },
} as const;

const idParams = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", format: "uuid" } },
} as const;

const directorInputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "designation"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 150, pattern: "\\S" },
    designation: { type: "string", enum: ["Managing Director", "Director"] },
  },
} as const;

const directorUpdateSchema = {
  ...directorInputSchema,
  required: [],
  minProperties: 1,
  properties: {
    ...directorInputSchema.properties,
    isActive: { type: "boolean" },
  },
} as const;

const contributionInputSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "directorId",
    "amount",
    "contributionDate",
    "contributionType",
    "bankTransactionReference",
    "paymentMethod",
  ],
  properties: {
    directorId: { type: "string", format: "uuid" },
    amount: { type: "string", pattern: "^(?=.*[1-9])(?:0|[1-9]\\d{0,11})(?:\\.\\d{1,2})?$" },
    contributionDate: { type: "string", format: "date" },
    contributionType: {
      type: "string",
      enum: ["Share capital", "Other legally approved category"],
    },
    bankTransactionReference: { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" },
    paymentMethod: {
      type: "string",
      enum: ["Bank transfer", "Cheque", "Other approved method"],
    },
    supportingDocumentReference: { type: "string", maxLength: 512 },
    remarks: { type: "string", maxLength: 2000 },
  },
} as const;

const verificationSchema = {
  type: "object",
  additionalProperties: false,
  required: ["status", "remarks"],
  properties: {
    status: { type: "string", enum: ["Verified", "Rejected"] },
    remarks: { type: "string", minLength: 1, maxLength: 2000, pattern: "\\S" },
  },
} as const;

function sendError(error: unknown, reply: {
  status: (code: number) => { send: (body: { error: string }) => unknown };
}): unknown {
  if (error instanceof CompanyManagementError) {
    return reply.status(error.statusCode).send({ error: error.message });
  }
  if (
    error && typeof error === "object" && "code" in error &&
    (error.code === "23503" || error.code === "23514" || error.code === "22P02")
  ) {
    return reply.status(400).send({ error: "The company record contains an invalid reference or value." });
  }
  if (error && typeof error === "object" && "code" in error && error.code === "23505") {
    return reply.status(409).send({ error: "The company record conflicts with an existing record." });
  }
  throw error;
}

export async function companyManagementRoutes(app: FastifyInstance): Promise<void> {
  app.get("/company/dashboard", {
    preHandler: requirePermission("company.dashboard.read"),
    schema: {
      summary: "Get company management dashboard",
      description: "Returns persisted active directors, verified capital contributions, recorded personal-loan counts and approved member counts. Monthly growth is based on actual personal-loan disbursements.",
      tags: ["Company management"],
      security: [{ sessionCookie: [] }],
    },
  }, async () => CompanyRepository.dashboard());

  app.get("/company/directors", {
    preHandler: requirePermission("company.directors.read"),
    schema: {
      summary: "List active company directors",
      tags: ["Company management"],
      security: [{ sessionCookie: [] }],
    },
  }, async () => CompanyRepository.listDirectors());

  app.post<{ Body: CompanyDirectorInput }>("/company/directors", {
    preHandler: requirePermission("company.directors.create"),
    schema: {
      summary: "Add a company director",
      tags: ["Company management"],
      security: [{ sessionCookie: [] }],
      body: directorInputSchema,
      response: { 201: { type: "object" }, 400: errorSchema },
    },
  }, async (req, reply) => {
    try {
      const director = await CompanyRepository.createDirector(req.session.userId!, req.body);
      return reply.status(201).send(director);
    } catch (error) {
      return sendError(error, reply);
    }
  });

  app.patch<{ Params: { id: string }; Body: CompanyDirectorUpdate }>("/company/directors/:id", {
    preHandler: requirePermission("company.directors.update"),
    schema: {
      summary: "Update or deactivate a company director",
      tags: ["Company management"],
      security: [{ sessionCookie: [] }],
      params: idParams,
      body: directorUpdateSchema,
      response: { 200: { type: "object" }, 400: errorSchema, 404: errorSchema },
    },
  }, async (req, reply) => {
    try {
      const director = await CompanyRepository.updateDirector(req.params.id, req.body);
      if (!director) return reply.status(404).send({ error: "Company director not found." });
      return director;
    } catch (error) {
      return sendError(error, reply);
    }
  });

  app.get<{ Querystring: { status?: string; search?: string } }>("/company/contributions", {
    preHandler: requirePermission("company.contributions.read"),
    schema: {
      summary: "List capital contributions",
      tags: ["Company management"],
      security: [{ sessionCookie: [] }],
      querystring: {
        type: "object",
        additionalProperties: false,
        properties: {
          status: { type: "string", enum: ["Pending", "Verified", "Rejected"] },
          search: { type: "string", maxLength: 120 },
        },
      },
    },
  }, async (req) => CompanyRepository.listContributions(req.query));

  app.post<{ Body: CapitalContributionInput }>("/company/contributions", {
    preHandler: requirePermission("company.contributions.create"),
    schema: {
      summary: "Record a pending capital contribution",
      description: "Creates a contribution record requiring a bank transaction reference. Contributions remain pending until an administrator verifies or rejects them; amounts never determine shareholding.",
      tags: ["Company management"],
      security: [{ sessionCookie: [] }],
      body: contributionInputSchema,
      response: { 201: { type: "object" }, 400: errorSchema },
    },
  }, async (req, reply) => {
    try {
      const contribution = await CompanyRepository.createContribution(req.session.userId!, req.body);
      return reply.status(201).send(contribution);
    } catch (error) {
      return sendError(error, reply);
    }
  });

  app.patch<{ Params: { id: string }; Body: ContributionVerificationInput }>(
    "/company/contributions/:id/verification",
    {
      preHandler: requirePermission("company.contributions.verify"),
      schema: {
        summary: "Verify or reject a capital contribution",
        tags: ["Company management"],
        security: [{ sessionCookie: [] }],
        params: idParams,
        body: verificationSchema,
        response: { 200: { type: "object" }, 400: errorSchema, 404: errorSchema, 409: errorSchema },
      },
    },
    async (req, reply) => {
      try {
        const contribution = await CompanyRepository.verifyContribution(
          req.session.userId!,
          req.params.id,
          req.body,
        );
        if (!contribution) return reply.status(404).send({ error: "Capital contribution not found." });
        return contribution;
      } catch (error) {
        return sendError(error, reply);
      }
    },
  );
}
