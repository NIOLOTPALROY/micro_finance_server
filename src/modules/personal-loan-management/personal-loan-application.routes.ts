import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { authenticate, requirePermission } from "../auth/auth.middleware";
import { pool } from "../../shared/database/pool";
import { PersonalLoanApplicationRepository } from "./personal-loan-application.repository";
import type { PersonalLoanApplicationBody } from "./personal-loan-application.types";

const documentSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "type", "size"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 255 },
    type: { type: "string", maxLength: 100 },
    size: { type: "integer", minimum: 0 },
    category: { type: "string", maxLength: 100 },
  },
} as const;

const applicationSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "loanType", "memberRecordId", "applicantName", "memberId",
    "mobileNumber", "branch", "requestedAmount", "purpose",
    "applicationDate", "assignedEmployee", "member", "loan", "interest",
    "repayment", "guarantor", "documents",
  ],
  properties: {
    loanType: { type: "string", const: "Personal" },
    memberRecordId: { type: "string", format: "uuid" },
    applicantName: { type: "string", minLength: 1, maxLength: 200 },
    memberId: { type: "string", minLength: 1, maxLength: 50 },
    mobileNumber: { type: "string", minLength: 1, maxLength: 30 },
    branch: { type: "string", minLength: 1, maxLength: 200 },
    requestedAmount: { type: "number", minimum: 1000, maximum: 999999999999.99 },
    purpose: { type: "string", minLength: 1, maxLength: 2000, pattern: "\\S" },
    applicationDate: { type: "string", format: "date" },
    assignedEmployee: { type: "string", maxLength: 200 },
    member: {
      type: "object",
      additionalProperties: false,
      required: ["registrationDate", "kycStatus", "address"],
      properties: {
        registrationDate: { type: "string", maxLength: 30 },
        kycStatus: { type: "string", maxLength: 100 },
        existingActiveLoans: { type: "integer", minimum: 0 },
        address: { type: "string", maxLength: 2000 },
      },
    },
    loan: {
      type: "object",
      additionalProperties: false,
      required: ["product", "duration", "durationUnit", "remarks"],
      properties: {
        product: { type: "string", minLength: 1, maxLength: 200 },
        duration: { type: "integer", minimum: 1, maximum: 1200 },
        durationUnit: { type: "string", enum: ["Days", "Weeks", "Fortnights", "Months"] },
        remarks: { type: "string", maxLength: 2000 },
      },
    },
    interest: {
      type: "object",
      additionalProperties: false,
      required: [
        "method", "annualRate", "processingFee", "insuranceCharge",
        "otherCharges", "penaltyAmount", "estimatedInterest",
        "estimatedTotalRepayment", "estimatedInstalment",
      ],
      properties: {
        method: { type: "string", enum: ["Flat", "Reducing Balance"] },
        annualRate: { type: "number", minimum: 0, maximum: 1000 },
        processingFee: { type: "number", minimum: 0 },
        insuranceCharge: { type: "number", minimum: 0 },
        otherCharges: { type: "number", minimum: 0 },
        penaltyAmount: { type: "number", minimum: 0 },
        estimatedInterest: { type: "number", minimum: 0 },
        estimatedTotalRepayment: { type: "number", minimum: 0 },
        estimatedInstalment: { type: "number", minimum: 0 },
      },
    },
    repayment: {
      type: "object",
      additionalProperties: false,
      required: [
        "frequency", "firstRepaymentDate", "numberOfInstalments",
        "gracePeriod", "nonWorkingDayAdjustment", "roundingMethod",
      ],
      properties: {
        frequency: { type: "string", enum: ["Daily", "Weekly", "Fortnightly", "Monthly", "Custom"] },
        customIntervalDays: { type: "integer", minimum: 1, maximum: 365 },
        firstRepaymentDate: { type: "string", format: "date" },
        numberOfInstalments: { type: "integer", minimum: 1, maximum: 10000 },
        gracePeriod: { type: "string", maxLength: 100 },
        nonWorkingDayAdjustment: { type: "string", maxLength: 100 },
        roundingMethod: { type: "string", maxLength: 100 },
      },
    },
    guarantor: {
      type: "object",
      additionalProperties: false,
      required: ["name", "relationship", "mobileNumber", "address", "identityVerificationStatus"],
      properties: {
        name: { type: "string", maxLength: 200 },
        relationship: { type: "string", maxLength: 100 },
        mobileNumber: { type: "string", maxLength: 30 },
        address: { type: "string", maxLength: 2000 },
        identityVerificationStatus: { type: "string", maxLength: 100 },
      },
    },
    documents: { type: "array", maxItems: 20, items: documentSchema },
  },
} as const;

const bodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["application", "status"],
  properties: {
    application: applicationSchema,
    status: { type: "string", enum: ["Draft", "Pending Verification"] },
  },
} as const;

export async function personalLoanApplicationRoutes(
  app: FastifyInstance,
): Promise<void> {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    "/personal-loan-officers",
    {
      preHandler: [authenticate, requirePermission("personal_loans.create")],
      schema: {
        tags: ["Personal loan applications"],
        summary: "List active employees eligible to be assigned as loan officers",
      },
    },
    async () => {
      const result = await pool.query<{ id: string; name: string }>(
        `SELECT id, name
         FROM users
         WHERE role = 'employee' AND employee_status = 'active'
         ORDER BY name, id`,
      );
      return { employees: result.rows };
    },
  );

  typedApp.get(
    "/personal-loan-applications",
    {
      preHandler: [authenticate, requirePermission("personal_loans.read")],
      schema: {
        tags: ["Personal loan applications"],
        summary: "List personal loan applications",
      },
    },
    async () => ({ data: await PersonalLoanApplicationRepository.findAll() }),
  );

  typedApp.post<{ Body: PersonalLoanApplicationBody }>(
    "/personal-loan-applications",
    {
      preHandler: [authenticate, requirePermission("personal_loans.create")],
      schema: {
        tags: ["Personal loan applications"],
        summary: "Create a personal loan application",
        body: bodySchema,
      },
    },
    async (request, reply) => {
      const application = await PersonalLoanApplicationRepository.create(
        request.body,
        request.session.userId!,
      );
      return reply.status(201).send({ application });
    },
  );

  typedApp.patch<{ Params: { id: string }; Body: PersonalLoanApplicationBody }>(
    "/personal-loan-applications/:id",
    {
      preHandler: [authenticate, requirePermission("personal_loans.create")],
      schema: {
        tags: ["Personal loan applications"],
        summary: "Update a personal loan draft",
        params: {
          type: "object",
          required: ["id"],
          properties: {
            id: { type: "string", pattern: "^PL-[0-9]{4}-[0-9]{6,}$" },
          },
        },
        body: bodySchema,
      },
    },
    async (request) => ({
      application: await PersonalLoanApplicationRepository.updateDraft(
        request.params.id,
        request.body,
        request.session.userId!,
      ),
    }),
  );
}
