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

const errorResponseSchema = {
    type: "object",
    properties: {
        statusCode: { type: "integer" },
        code: { type: "string" },
        error: { type: "string" },
        message: { type: "string" },
    },
} as const;

const personalLoanApplicationResponseSchema = {
    type: "object",
    required: [
        "id", "status", "submittedAt", "verificationStatus",
        "verificationOfficer", "verificationResult", "currentApprovalLevel",
        "assignedApprover", "internalNotes", "activity", "loanType",
        "memberRecordId", "applicantName", "memberId", "mobileNumber",
        "branch", "requestedAmount", "purpose", "applicationDate",
        "assignedEmployee", "member", "loan", "interest", "repayment",
        "guarantor", "documents",
    ],
    properties: {
        id: { type: "string" },
        status: {
            type: "string",
            enum: ["Draft", "Pending Verification", "Pending Approval", "Approved", "Rejected", "Returned for Correction"],
        },
        submittedAt: { type: "string", format: "date-time" },
        verificationStatus: { type: "string", enum: ["Pending", "Verified", "Issues found"] },
        verificationOfficer: { type: "string" },
        verificationResult: { type: "string" },
        currentApprovalLevel: { type: "string" },
        assignedApprover: { type: "string" },
        internalNotes: { type: "array", items: { type: "string" } },
        activity: {
            type: "array",
            items: {
                type: "object",
                required: ["action", "actor", "date"],
                properties: {
                    action: { type: "string" },
                    actor: { type: "string" },
                    date: { type: "string", format: "date-time" },
                },
            },
        },
        loanType: { type: "string", const: "Personal" },
        memberRecordId: { type: "string", format: "uuid" },
        applicantName: { type: "string" },
        memberId: { type: "string" },
        mobileNumber: { type: "string" },
        branch: { type: "string" },
        requestedAmount: { type: "number" },
        purpose: { type: "string" },
        applicationDate: { type: "string", format: "date" },
        assignedEmployee: { type: "string" },
        member: {
            type: "object",
            required: ["registrationDate", "kycStatus", "address"],
            properties: {
                registrationDate: { type: "string" },
                kycStatus: { type: "string" },
                existingActiveLoans: { type: "integer", minimum: 0 },
                address: { type: "string" },
            },
        },
        loan: {
            type: "object",
            required: ["product", "duration", "durationUnit", "remarks"],
            properties: {
                product: { type: "string" },
                duration: { type: "integer" },
                durationUnit: { type: "string", enum: ["Days", "Weeks", "Fortnights", "Months"] },
                remarks: { type: "string" },
            },
        },
        interest: {
            type: "object",
            required: [
                "method", "annualRate", "processingFee", "insuranceCharge",
                "otherCharges", "penaltyAmount", "estimatedInterest",
                "estimatedTotalRepayment", "estimatedInstalment",
            ],
            properties: {
                method: { type: "string", enum: ["Flat", "Reducing Balance"] },
                annualRate: { type: "number" },
                processingFee: { type: "number" },
                insuranceCharge: { type: "number" },
                otherCharges: { type: "number" },
                penaltyAmount: { type: "number" },
                estimatedInterest: { type: "number" },
                estimatedTotalRepayment: { type: "number" },
                estimatedInstalment: { type: "number" },
            },
        },
        repayment: {
            type: "object",
            required: [
                "frequency", "firstRepaymentDate", "numberOfInstalments",
                "gracePeriod", "nonWorkingDayAdjustment", "roundingMethod",
            ],
            properties: {
                frequency: { type: "string", enum: ["Daily", "Weekly", "Fortnightly", "Monthly", "Custom"] },
                customIntervalDays: { type: "integer", minimum: 1 },
                firstRepaymentDate: { type: "string", format: "date" },
                numberOfInstalments: { type: "integer" },
                gracePeriod: { type: "string" },
                nonWorkingDayAdjustment: { type: "string" },
                roundingMethod: { type: "string" },
            },
        },
        guarantor: {
            type: "object",
            required: ["name", "relationship", "mobileNumber", "address", "identityVerificationStatus"],
            properties: {
                name: { type: "string" },
                relationship: { type: "string" },
                mobileNumber: { type: "string" },
                address: { type: "string" },
                identityVerificationStatus: { type: "string" },
            },
        },
        documents: {
            type: "array",
            items: {
                type: "object",
                required: ["name", "type", "size"],
                properties: {
                    name: { type: "string" },
                    type: { type: "string" },
                    size: { type: "integer" },
                    category: { type: "string" },
                },
            },
        },
    },
} as const;

const applicationItemResponseSchema = {
    type: "object",
    required: ["application"],
    properties: {
        application: personalLoanApplicationResponseSchema,
    },
} as const;

const applicationListResponseSchema = {
    type: "object",
    required: ["data"],
    properties: {
        data: {
            type: "array",
            items: personalLoanApplicationResponseSchema,
        },
    },
} as const;

const loanOfficerListResponseSchema = {
    type: "object",
    required: ["employees"],
    properties: {
        employees: {
            type: "array",
            items: {
                type: "object",
                required: ["id", "name"],
                properties: {
                    id: { type: "string", format: "uuid" },
                    name: { type: "string" },
                },
            },
        },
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
                description:
                    "Returns active employee accounts. Administrators are not included; the client may use Admin as the default assignee.",
                response: {
                    200: loanOfficerListResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                },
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
                description:
                    "Returns saved personal loan applications in newest-first order. Requires an authenticated administrator or an employee with personal_loans.read.",
                response: {
                    200: applicationListResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                },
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
                description:
                    "Creates a draft or submits an application for verification. The selected member's current identity, contact, branch, registration, and KYC data are loaded by the server; application details are encrypted at rest.",
                body: bodySchema,
                response: {
                    201: applicationItemResponseSchema,
                    400: errorResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                    404: errorResponseSchema,
                    503: errorResponseSchema,
                },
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
                description:
                    "Updates a draft created by the authenticated user. Set status to Pending Verification to submit it; submitted or other users' applications cannot be edited through this endpoint.",
                params: {
                    type: "object",
                    required: ["id"],
                    properties: {
                        id: {
                            type: "string",
                            pattern: "^PL-[0-9]{4}-[0-9]{6,}$",
                            description: "Application number returned by the create endpoint.",
                        },
                    },
                },
                body: bodySchema,
                response: {
                    200: applicationItemResponseSchema,
                    400: errorResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                    404: errorResponseSchema,
                    503: errorResponseSchema,
                },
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
