import type { FastifyInstance, FastifyReply } from "fastify";
import { authenticate, requirePermission } from "../auth/auth.middleware";
import {
  RDRepositoryError,
  TermDepositRepository,
} from "./term-deposit.repository";

function errorReply(reply: FastifyReply, error: unknown) {
  if (error instanceof RDRepositoryError) {
    return reply.status(error.statusCode).send({ error: error.message });
  }
  throw error;
}

export async function termDepositRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Querystring: { search?: string } }>(
    "/term-deposits/members",
    {
      preHandler: [authenticate, requirePermission("members.read")],
      schema: {
        querystring: {
          type: "object",
          properties: { search: { type: "string", maxLength: 100 } },
          additionalProperties: false,
        },
      },
    },
    async (request) => ({
      data: await TermDepositRepository.listMembers(request.query.search),
    }),
  );

  app.get(
    "/term-deposits/collectors",
    { preHandler: [authenticate, requirePermission("personal_loans.read")] },
    async () => ({ data: await TermDepositRepository.listCollectors() }),
  );

  app.get<{
    Querystring: {
      search?: string;
      branch?: string;
      status?: string;
      memberId?: string;
      page?: number;
      limit?: number;
    };
  }>(
    "/term-deposit-accounts",
    {
      preHandler: [authenticate, requirePermission("personal_loans.read")],
      schema: {
        querystring: {
          type: "object",
          properties: {
            search: { type: "string", maxLength: 100 },
            branch: { type: "string", maxLength: 150 },
            status: { type: "string", enum: ["", "Active", "Overdue", "Matured", "Closed", "Draft", "Open", "Maturity"] },
            memberId: { type: "string", format: "uuid" },
            page: { type: "integer", minimum: 1, default: 1 },
            limit: { type: "integer", minimum: 1, maximum: 100, default: 25 },
          },
          additionalProperties: false,
        },
      },
    },
    async (request) => TermDepositRepository.listAccounts({
      ...request.query,
      page: request.query.page ?? 1,
      limit: request.query.limit ?? 25,
    }),
  );

  app.post<{
    Body: {
      memberId: string;
      nomineeName: string;
      nomineeRelationship: string;
      nomineeDateOfBirth: string;
      nomineeProof: string;
      nomineeProofReference?: string;
      productName: string;
      installmentAmount: number;
      frequency: "Daily" | "Weekly" | "Monthly" | "Yearly";
      annualRate: number;
      tenurePeriods: number;
      lockPeriod: number;
      lockPeriodFrequency: "Daily" | "Weekly" | "Monthly" | "Yearly";
      gracePeriodDays: number;
      startDate: string;
      collectedById?: string;
      status: "Draft" | "Active";
    };
  }>(
    "/term-deposit-accounts",
    {
      preHandler: [authenticate, requirePermission("personal_loans.create")],
      schema: {
        body: {
          type: "object",
          required: [
            "memberId", "nomineeName", "nomineeRelationship", "nomineeDateOfBirth",
            "nomineeProof", "productName", "installmentAmount", "frequency",
            "annualRate", "tenurePeriods", "lockPeriod", "lockPeriodFrequency",
            "gracePeriodDays", "startDate", "status",
          ],
          properties: {
            memberId: { type: "string", format: "uuid" },
            nomineeName: { type: "string", minLength: 1, maxLength: 200 },
            nomineeRelationship: { type: "string", minLength: 1, maxLength: 40 },
            nomineeDateOfBirth: { type: "string", format: "date" },
            nomineeProof: { type: "string", minLength: 1, maxLength: 40 },
            nomineeProofReference: { type: "string", maxLength: 512 },
            productName: { type: "string", minLength: 1, maxLength: 200 },
            installmentAmount: { type: "number", minimum: 100 },
            frequency: { type: "string", enum: ["Daily", "Weekly", "Monthly", "Yearly"] },
            annualRate: { type: "number", minimum: 0, maximum: 30 },
            tenurePeriods: { type: "integer", minimum: 1, maximum: 1000 },
            lockPeriod: { type: "integer", minimum: 0, maximum: 1000 },
            lockPeriodFrequency: { type: "string", enum: ["Daily", "Weekly", "Monthly", "Yearly"] },
            gracePeriodDays: { type: "integer", minimum: 0, maximum: 30 },
            startDate: { type: "string", format: "date" },
            collectedById: { type: "string", format: "uuid" },
            status: { type: "string", enum: ["Draft", "Active"] },
          },
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      try {
        const account = await TermDepositRepository.create(
          request.body,
          request.session.userId!,
        );
        return reply.status(201).send({ account });
      } catch (error) {
        return errorReply(reply, error);
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    "/term-deposit-accounts/:id",
    { preHandler: [authenticate, requirePermission("personal_loans.read")] },
    async (request, reply) => {
      const result = await TermDepositRepository.getAccount(request.params.id);
      if (!result) return reply.status(404).send({ error: "RD account not found." });
      return reply.send(result);
    },
  );

  app.post<{
    Params: { id: string };
    Body: {
      paymentMethod: "Cash" | "Bank transfer" | "UPI" | "Cheque";
      reference?: string;
      idempotencyKey: string;
    };
  }>(
    "/term-deposit-accounts/:id/collections",
    {
      preHandler: [authenticate, requirePermission("personal_loans.update")],
      schema: {
        body: {
          type: "object",
          required: ["paymentMethod", "idempotencyKey"],
          properties: {
            paymentMethod: { type: "string", enum: ["Cash", "Bank transfer", "UPI", "Cheque"] },
            reference: { type: "string", maxLength: 200 },
            idempotencyKey: { type: "string", format: "uuid" },
          },
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      try {
        const result = await TermDepositRepository.collect(
          request.params.id,
          request.body,
          request.session.userId!,
        );
        return reply.send(result);
      } catch (error) {
        return errorReply(reply, error);
      }
    },
  );

  app.post<{
    Params: { id: string };
    Body: { type: "Maturity" | "Early"; reference: string; reason?: string };
  }>(
    "/term-deposit-accounts/:id/closure",
    {
      preHandler: [authenticate, requirePermission("personal_loans.update")],
      schema: {
        body: {
          type: "object",
          required: ["type", "reference"],
          properties: {
            type: { type: "string", enum: ["Maturity", "Early"] },
            reference: { type: "string", minLength: 1, maxLength: 200 },
            reason: { type: "string", maxLength: 2000 },
          },
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      try {
        const account = await TermDepositRepository.close(
          request.params.id,
          request.body,
          request.session.userId!,
        );
        return reply.send({ account });
      } catch (error) {
        return errorReply(reply, error);
      }
    },
  );
}
