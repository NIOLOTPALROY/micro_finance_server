import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { authenticate, requirePermission, requireRole } from "../auth/auth.middleware";
import { pool } from "../../shared/database/pool";
import { PersonalLoanApplicationRepository } from "./personal-loan-application.repository";
import { PersonalLoanAccountRepository } from "./personal-loan-account.repository";
import type { PersonalLoanCollectionQuery } from "./personal-loan-account.repository";
import { personalLoanAgentRoutes } from "./personal-loan-agent.routes";
import type { PersonalLoanRepaymentBody } from "./personal-loan-account.types";
import type {
    PersonalLoanApplicationBody,
    PersonalLoanDisbursementBody,
    PersonalLoanDisbursementRejectionBody,
    PersonalLoanTransitionBody,
} from "./personal-loan-application.types";
import { MobilePaymentRepository, type MobilePaymentInput, type MobilePaymentQuery } from "./mobile-payment.repository";
import { ManualUpiPaymentRepository } from "./manual-upi-payment.repository";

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
        assignedEmployeeId: { type: "string", format: "uuid" },
        member: {
            type: "object",
            additionalProperties: false,
            required: ["registrationDate", "address"],
            properties: {
                registrationDate: { type: "string", maxLength: 30 },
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
        "applicationDecision", "applicationDecisionByName",
        "applicationDecisionAt",
        "applicationDecisionNote", "disbursementDecision",
        "disbursementDecisionByName",
        "disbursementDecisionAt", "disbursementDecisionNote",
        "disbursementProofStatus",
        "memberRecordId", "applicantName", "memberId", "mobileNumber",
        "branch", "requestedAmount", "purpose", "applicationDate",
        "assignedEmployee", "member", "loan", "interest", "repayment",
        "guarantor", "documents",
    ],
    properties: {
        id: { type: "string" },
        status: {
            type: "string",
            enum: ["Draft", "Pending Verification", "Pending Approval", "Approved", "Pending Disbursement", "Disbursement Rejected", "Rejected", "Returned for Correction", "Disbursed"],
        },
        submittedAt: { type: "string", format: "date-time" },
        verificationStatus: { type: "string", enum: ["Pending", "Verified", "Issues found"] },
        verificationOfficer: { type: "string" },
        verificationResult: { type: "string" },
        currentApprovalLevel: { type: "string" },
        assignedApprover: { type: "string" },
        applicationDecision: { type: ["string", "null"], enum: ["Accepted", "Rejected", null] },
        applicationDecisionByName: { type: ["string", "null"] },
        applicationDecisionAt: { type: ["string", "null"], format: "date-time" },
        applicationDecisionNote: { type: ["string", "null"] },
        disbursementDecision: { type: ["string", "null"], enum: ["Approved", "Rejected", null] },
        disbursementDecisionByName: { type: ["string", "null"] },
        disbursementDecisionAt: { type: ["string", "null"], format: "date-time" },
        disbursementDecisionNote: { type: ["string", "null"] },
        disbursementProofStatus: {
            type: ["string", "null"],
            enum: ["Pending Upload", "Uploaded", null],
        },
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
        assignedEmployeeId: { type: "string", format: "uuid" },
        member: {
            type: "object",
            required: ["registrationDate", "address"],
            properties: {
                registrationDate: { type: "string" },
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

const personalLoanApplicationSummaryResponseSchema = {
    type: "object",
    additionalProperties: false,
    required: [
        "id", "status", "submittedAt", "verificationStatus",
        "verificationOfficer", "verificationResult", "currentApprovalLevel",
        "assignedApprover", "applicationDecisionByName",
        "applicationDecisionAt", "disbursementProofStatus", "loanType",
        "applicantName", "memberId", "mobileNumber", "branch",
        "requestedAmount", "purpose", "applicationDate", "assignedEmployee",
    ],
    properties: {
        id: { type: "string" },
        status: {
            type: "string",
            enum: ["Draft", "Pending Verification", "Pending Approval", "Approved", "Pending Disbursement", "Disbursement Rejected", "Rejected", "Returned for Correction", "Disbursed"],
        },
        submittedAt: { type: "string", format: "date-time" },
        verificationStatus: { type: "string", enum: ["Pending", "Verified", "Issues found"] },
        verificationOfficer: { type: "string" },
        verificationResult: { type: "string" },
        currentApprovalLevel: { type: "string" },
        assignedApprover: { type: "string" },
        applicationDecisionByName: { type: ["string", "null"] },
        applicationDecisionAt: { type: ["string", "null"], format: "date-time" },
        disbursementProofStatus: {
            type: ["string", "null"],
            enum: ["Pending Upload", "Uploaded", null],
        },
        loanType: { type: "string", const: "Personal" },
        applicantName: { type: "string" },
        memberId: { type: "string" },
        mobileNumber: { type: "string" },
        branch: { type: "string" },
        requestedAmount: { type: "number" },
        purpose: { type: "string" },
        applicationDate: { type: "string", format: "date" },
        assignedEmployee: { type: "string" },
    },
} as const;

const applicationListResponseSchema = {
    type: "object",
    required: ["data", "total", "page", "limit"],
    properties: {
        total: { type: "integer", minimum: 0 },
        page: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        data: {
            type: "array",
            items: personalLoanApplicationSummaryResponseSchema,
        },
    },
} as const;

const unifiedApplicationListResponseSchema = {
    type: "object",
    required: ["data", "total", "page", "limit"],
    properties: {
        total: { type: "integer", minimum: 0 },
        page: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        data: {
            type: "array",
            items: {
                type: "object",
                required: [
                    "id", "loanType", "status", "applicantName", "branch",
                    "requestedAmount", "applicationDate", "assignedEmployee",
                ],
                properties: {
                    id: { type: "string" },
                    loanType: { type: "string", enum: ["Personal", "Group"] },
                    status: { type: "string" },
                    applicantName: { type: "string" },
                    branch: { type: "string" },
                    requestedAmount: { type: "number" },
                    applicationDate: { type: "string" },
                    assignedEmployee: { type: "string" },
                },
                additionalProperties: true,
            },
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
                    employeeNumber: { type: "string" },
                },
            },
        },
    },
} as const;

const guarantorSummarySchema = {
    type: "object",
    required: ["name", "relationship", "mobileNumber", "address", "identityVerificationStatus"],
    properties: {
        name: { type: "string" },
        relationship: { type: "string" },
        mobileNumber: { type: "string" },
        address: { type: "string" },
        identityVerificationStatus: { type: "string" },
    },
} as const;

const accountSummarySchema = {
    type: "object",
    required: [
        "id", "applicationId", "memberRecordId", "memberId", "customerName",
        "mobileNumber", "branch", "loanDate", "amount", "interest", "payable",
        "payment", "due", "status", "product", "purpose", "guarantor",
    ],
    properties: {
        id: { type: "string", description: "Account number used in account URLs." },
        applicationId: { type: "string" },
        memberRecordId: { type: "string", format: "uuid" },
        memberId: { type: "string" },
        customerName: { type: "string" },
        mobileNumber: { type: "string" },
        branch: { type: "string" },
        loanDate: { type: "string", format: "date" },
        amount: { type: "number" },
        interest: { type: "number" },
        payable: { type: "number" },
        payment: { type: "number" },
        due: { type: "number" },
        status: { type: "string", enum: ["Active", "Closed"] },
        product: { type: "string" },
        purpose: { type: "string" },
        guarantor: guarantorSummarySchema,
    },
} as const;

const accountListResponseSchema = {
    type: "object",
    required: ["data", "total", "page", "limit"],
    properties: {
        data: {
            type: "array",
            items: {
                type: "object",
                required: [
                    "id", "applicationId", "memberRecordId", "memberId", "customerName",
                    "mobileNumber", "branch", "loanDate", "amount", "interest", "payable",
                    "payment", "due", "status",
                ],
                properties: {
                    id: { type: "string" },
                    applicationId: { type: "string" },
                    memberRecordId: { type: "string", format: "uuid" },
                    memberId: { type: "string" },
                    customerName: { type: "string" },
                    mobileNumber: { type: "string" },
                    branch: { type: "string" },
                    loanDate: { type: "string", format: "date" },
                    amount: { type: "number" },
                    interest: { type: "number" },
                    payable: { type: "number" },
                    payment: { type: "number" },
                    due: { type: "number" },
                    status: { type: "string", enum: ["Active", "Closed"] },
                },
            },
        },
        total: { type: "integer", minimum: 0 },
        page: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
    },
} as const;

const overdueAccountSchema = {
    ...accountSummarySchema,
    required: [...accountSummarySchema.required, "overdueAmount", "daysPastDue", "nextDueDate"],
    properties: {
        ...accountSummarySchema.properties,
        overdueAmount: { type: "number" },
        daysPastDue: { type: "integer", minimum: 0 },
        nextDueDate: { type: "string", format: "date" },
    },
} as const;

const overdueListResponseSchema = {
    type: "object",
    required: ["data"],
    properties: { data: { type: "array", items: overdueAccountSchema } },
} as const;

const accountDetailSchema = {
    ...accountSummarySchema,
    required: [...accountSummarySchema.required, "schedule", "transactions"],
    properties: {
        ...accountSummarySchema.properties,
        collectorId: { type: ["string", "null"] },
        officerName: { type: ["string", "null"] },
        schedule: {
            type: "array",
            items: {
                type: "object",
                required: ["installmentNumber", "dueDate", "amount", "paidAmount", "status"],
                properties: {
                    installmentNumber: { type: "integer" },
                    dueDate: { type: "string", format: "date" },
                    amount: { type: "number" },
                    paidAmount: { type: "number" },
                    status: { type: "string", enum: ["Pending", "Partial", "Paid"] },
                },
            },
        },
        transactions: {
            type: "array",
            items: {
                type: "object",
                required: ["id", "date", "amount", "paymentMethod", "reference", "receivedBy"],
                properties: {
                    id: { type: "string", format: "uuid" },
                    date: { type: "string", format: "date" },
                    amount: { type: "number" },
                    paymentMethod: { type: "string", enum: ["Cash", "Bank transfer", "UPI", "Cheque"] },
                    reference: { type: ["string", "null"] },
                    receivedBy: { type: "string" },
                },
            },
        },
    },
} as const;

const accountDetailResponseSchema = {
    type: "object",
    required: ["account"],
    properties: { account: accountDetailSchema },
} as const;

const repaymentBodySchema = {
    type: "object",
    additionalProperties: false,
    required: ["amount", "paymentMethod"],
    properties: {
        amount: { type: "number", exclusiveMinimum: 0, maximum: 999999999999.99 },
        paymentMethod: { type: "string", enum: ["Cash", "Bank transfer", "UPI", "Cheque"] },
        reference: { type: "string", maxLength: 200 },
        notes: { type: "string", maxLength: 2000 },
    },
} as const;

const verificationBodySchema = {
    type: "object",
    additionalProperties: false,
    required: ["decision"],
    properties: {
        decision: { type: "string", enum: ["pass", "return"] },
        note: { type: "string", maxLength: 2000 },
    },
    allOf: [{
        if: { properties: { decision: { const: "return" } }, required: ["decision"] },
        then: { required: ["note"], properties: { note: { type: "string", minLength: 1, pattern: "\\S" } } },
    }],
} as const;

const decisionBodySchema = {
    type: "object",
    additionalProperties: false,
    required: ["decision"],
    properties: {
        decision: { type: "string", enum: ["accept", "reject"] },
        note: { type: "string", maxLength: 2000 },
    },
    allOf: [{
        if: { properties: { decision: { const: "reject" } }, required: ["decision"] },
        then: { required: ["note"], properties: { note: { type: "string", minLength: 1, pattern: "\\S" } } },
    }],
} as const;

const disbursementRejectionBodySchema = {
    type: "object",
    additionalProperties: false,
    required: ["note"],
    properties: {
        note: { type: "string", minLength: 1, maxLength: 2000, pattern: "\\S" },
    },
} as const;

const disbursementBodySchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        disbursementDate: { type: "string", format: "date" },
    },
} as const;

const accountParamsSchema = {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string", pattern: "^PLA-[0-9]{4}-[0-9]{6,}$" } },
} as const;

const collectionQuerySchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        from_date: { type: "string", format: "date" },
        to_date: { type: "string", format: "date" },
        search: { type: "string", maxLength: 200 },
        status: { type: "string", enum: ["all", "unpaid", "overdue", "paid"], default: "all" },
        page: { type: "integer", minimum: 1, default: 1 },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
    },
} as const;

const accountListQuerySchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        search: { type: "string", maxLength: 200 },
        status: { type: "string", enum: ["Active", "Closed"] },
        page: { type: "integer", minimum: 1, default: 1 },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 25 },
    },
} as const;

const collectionInstallmentsResponseSchema = {
    type: "object",
    required: ["data", "total", "page", "limit", "summary"],
    properties: {
        data: {
            type: "array",
            items: {
                type: "object",
                required: [
                    "id", "accountId", "accountNo", "memberRecordId", "memberId",
                    "customerName", "mobileNumber", "branch", "product",
                    "installmentNumber", "dueDate", "amount", "paidAmount",
                    "outstanding", "status", "daysPastDue",
                ],
                properties: {
                    id: { type: "string", format: "uuid" },
                    accountId: { type: "string", format: "uuid" },
                    accountNo: { type: "string" },
                    memberRecordId: { type: "string", format: "uuid" },
                    memberId: { type: "string" },
                    customerName: { type: "string" },
                    mobileNumber: { type: "string" },
                    branch: { type: "string" },
                    product: { type: "string" },
                    installmentNumber: { type: "integer" },
                    dueDate: { type: "string", format: "date" },
                    amount: { type: "number" },
                    paidAmount: { type: "number" },
                    outstanding: { type: "number" },
                    status: { type: "string", enum: ["Pending", "Partial", "Paid"] },
                    daysPastDue: { type: "integer", minimum: 0 },
                },
            },
        },
        total: { type: "integer", minimum: 0 },
        page: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        summary: {
            type: "object",
            required: ["scheduled", "paid", "outstanding"],
            properties: {
                scheduled: { type: "number" },
                paid: { type: "number" },
                outstanding: { type: "number" },
            },
        },
    },
} as const;

const collectionRepaymentsResponseSchema = {
    type: "object",
    required: ["data", "total", "page", "limit", "totalAmount"],
    properties: {
        data: {
            type: "array",
            items: {
                type: "object",
                required: [
                    "id", "accountNo", "memberId", "customerName", "branch",
                    "date", "amount", "paymentMethod", "reference", "receivedBy",
                ],
                properties: {
                    id: { type: "string", format: "uuid" },
                    accountNo: { type: "string" },
                    memberId: { type: "string" },
                    customerName: { type: "string" },
                    branch: { type: "string" },
                    date: { type: "string", format: "date-time" },
                    amount: { type: "number" },
                    paymentMethod: { type: "string", enum: ["Cash", "Bank transfer", "UPI", "Cheque"] },
                    reference: { type: ["string", "null"] },
                    receivedBy: { type: "string" },
                },
            },
        },
        total: { type: "integer", minimum: 0 },
        page: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        totalAmount: { type: "number" },
    },
} as const;

const applicationParamsSchema = {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string", pattern: "^PL-[0-9]{4}-[0-9]{6,}$" } },
} as const;

interface PersonalLoanCollectionQuerystring {
    from_date?: string;
    to_date?: string;
    search?: string;
    status?: PersonalLoanCollectionQuery["status"];
    page?: number;
    limit?: number;
}

interface PersonalLoanAccountListQuerystring {
    search?: string;
    status?: "Active" | "Closed";
    page?: number;
    limit?: number;
}

async function requirePanel(request: FastifyRequest, reply: FastifyReply) {
    if (request.session.agentLogin) {
        return reply.status(403).send({ error: "Mobile collections must be submitted for panel review." });
    }
}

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
                `SELECT u.id, u.name, COALESCE(ep.employee_number, u.id::text) AS "employeeNumber"
                 FROM users u LEFT JOIN employee_profiles ep ON ep.employee_id = u.id
                 WHERE u.role = 'employee' AND u.employee_status = 'active'
                 ORDER BY u.name, u.id`,
            );
            return { employees: result.rows };
        },
    );

    typedApp.get<{
        Querystring: {
            page?: number;
            limit?: number;
            search?: string;
            branch?: string;
            status?: string;
            employee?: string;
            from?: string;
            to?: string;
        };
    }>(
        "/personal-loan-applications",
        {
            preHandler: [authenticate, requirePermission("personal_loans.read")],
            schema: {
                tags: ["Personal loan applications"],
                summary: "List personal loan applications",
                description:
                    "Returns filtered application summaries with server-side pagination. Fetch full details from GET /personal-loan-applications/{id} when needed.",
                querystring: {
                    type: "object",
                    properties: {
                        page: { type: "integer", minimum: 1, default: 1 },
                        limit: { type: "integer", minimum: 1, maximum: 50, default: 8 },
                        search: { type: "string", maxLength: 100 },
                        branch: { type: "string", maxLength: 200 },
                        status: { type: "string", maxLength: 50 },
                        employee: { type: "string", maxLength: 200 },
                        from: { type: "string", format: "date" },
                        to: { type: "string", format: "date" },
                    },
                    additionalProperties: false,
                },
                response: {
                    200: applicationListResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                },
            },
        },
        async (request) => {
            const page = request.query.page ?? 1;
            const limit = request.query.limit ?? 8;
            return {
                ...await PersonalLoanApplicationRepository.findSummaries({
                    ...request.query,
                    page,
                    limit,
                }),
                page,
                limit,
            };
        },
    );

    typedApp.get<{
        Querystring: {
            page?: number;
            limit?: number;
            search?: string;
            branch?: string;
            status?: string;
            employee?: string;
            from?: string;
            to?: string;
            loanType?: "Personal" | "Group";
        };
    }>(
        "/loan-applications",
        {
            preHandler: async (request, reply) => {
                const permissions = request.query.loanType === "Group"
                    ? ["group_loans.read"]
                    : request.query.loanType === "Personal"
                      ? ["personal_loans.read"]
                      : ["personal_loans.read", "group_loans.read"];
                for (const permission of permissions) {
                    await requirePermission(permission)(request, reply);
                    if (reply.sent) return;
                }
            },
            schema: {
                tags: ["Personal loan applications"],
                summary: "List filtered personal and group loan applications",
                querystring: {
                    type: "object",
                    properties: {
                        page: { type: "integer", minimum: 1, default: 1 },
                        limit: { type: "integer", minimum: 1, maximum: 50, default: 8 },
                        search: { type: "string", maxLength: 100 },
                        branch: { type: "string", maxLength: 200 },
                        status: { type: "string", maxLength: 50 },
                        employee: { type: "string", maxLength: 200 },
                        from: { type: "string", format: "date" },
                        to: { type: "string", format: "date" },
                        loanType: { type: "string", enum: ["Personal", "Group"] },
                    },
                    additionalProperties: false,
                },
                response: {
                    200: unifiedApplicationListResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                },
            },
        },
        async (request) => {
            const page = request.query.page ?? 1;
            const limit = request.query.limit ?? 8;
            return {
                ...await PersonalLoanApplicationRepository.findUnifiedSummaries({
                    ...request.query,
                    page,
                    limit,
                }),
                page,
                limit,
            };
        },
    );

    typedApp.get<{ Params: { id: string } }>(
        "/personal-loan-applications/:id",
        {
            preHandler: [authenticate, requirePermission("personal_loans.read")],
            schema: {
                tags: ["Personal loan applications", "Mobile loan agent"],
                summary: "Get a personal loan application",
                description:
                    "Returns one saved application, including nullable first- and second-stage decision audit fields. Used by the mobile agent app after selecting an application; send the sessionId cookie from POST /auth/login. Requires personal_loans.read.",
                security: [{ sessionCookie: [] }],
                params: applicationParamsSchema,
                response: {
                    200: applicationItemResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                    404: errorResponseSchema,
                },
            },
        },
        async (request, reply) => {
            const application = await PersonalLoanApplicationRepository.findById(
                request.params.id,
            );
            if (!application) {
                return reply.status(404).send({
                    statusCode: 404,
                    code: "NOT_FOUND",
                    error: "Not Found",
                    message: "Personal loan application not found",
                });
            }
            return { application };
        },
    );

    typedApp.post<{ Body: PersonalLoanApplicationBody }>(
        "/personal-loan-applications",
        {
            preHandler: [authenticate, requirePermission("personal_loans.create")],
            schema: {
                tags: ["Personal loan applications"],
                summary: "Create a personal loan application",
                description:
                    "Creates a draft or submits an application for verification. The selected member's current identity, contact, branch, registration, and address data are loaded by the server; application details are encrypted at rest.",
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
                summary: "Update or resubmit a personal loan application",
                description:
                    "Updates a draft or a returned-for-correction application created by the authenticated user. Set status to Pending Verification to submit it; other submitted applications cannot be edited through this endpoint.",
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

    typedApp.post<{ Params: { id: string }; Body: PersonalLoanTransitionBody }>(
        "/personal-loan-applications/:id/verify",
        {
            preHandler: [authenticate, requirePermission("personal_loans.verify")],
            schema: {
                tags: ["Personal loan applications"],
                summary: "Verify a personal loan application",
                description:
                    "Pass moves a Pending Verification application to Pending Approval; return moves it to Returned for Correction. The transition and audit activity are persisted.",
                params: applicationParamsSchema,
                body: verificationBodySchema,
                response: {
                    200: applicationItemResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                    404: errorResponseSchema,
                    409: errorResponseSchema,
                },
            },
        },
        async (request) => ({
            application: await PersonalLoanApplicationRepository.transition(
                request.params.id,
                "verify",
                request.body,
                request.session.userId!,
            ),
        }),
    );

    typedApp.post<{ Params: { id: string }; Body: PersonalLoanTransitionBody }>(
        "/personal-loan-applications/:id/decision",
        {
            preHandler: [authenticate, requirePermission("personal_loans.approve")],
            schema: {
                tags: ["Personal loan applications"],
                summary: "Accept or reject a personal loan application",
                description:
                    "Accept or reject applications in Pending Verification or legacy Pending Approval. Acceptance moves the application to Pending Disbursement. Rejection requires a nonblank note. The decision and audit data are persisted.",
                params: applicationParamsSchema,
                body: decisionBodySchema,
                response: {
                    200: applicationItemResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                    404: errorResponseSchema,
                    409: errorResponseSchema,
                },
            },
        },
        async (request) => ({
            application: await PersonalLoanApplicationRepository.transition(
                request.params.id,
                "decision",
                request.body,
                request.session.userId!,
            ),
        }),
    );

    typedApp.post<{ Params: { id: string }; Body: PersonalLoanDisbursementRejectionBody }>(
        "/personal-loan-applications/:id/disbursement-rejection",
        {
            preHandler: [authenticate, requirePermission("personal_loans.disburse")],
            schema: {
                tags: ["Personal loan applications"],
                summary: "Reject a personal loan disbursement",
                description:
                    "Rejects an application only while it is Pending Disbursement. A nonblank note and the reviewer audit data are persisted.",
                params: applicationParamsSchema,
                body: disbursementRejectionBodySchema,
                response: {
                    200: applicationItemResponseSchema,
                    400: errorResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                    404: errorResponseSchema,
                    409: errorResponseSchema,
                },
            },
        },
        async (request) => ({
            application: await PersonalLoanApplicationRepository.rejectDisbursement(
                request.params.id,
                request.body.note,
                request.session.userId!,
            ),
        }),
    );

    typedApp.post<{ Params: { id: string }; Body: PersonalLoanDisbursementBody }>(
        "/personal-loan-applications/:id/disburse",
        {
            preHandler: [authenticate, requirePermission("personal_loans.disburse")],
            schema: {
                tags: ["Personal loan accounts"],
                summary: "Approve and disburse a personal loan",
                description:
                    "Only Pending Disbursement applications can be disbursed. Creates the account and cent-exact installment schedule and atomically records the approval. Repeated requests for an already Disbursed application return its existing account.",
                params: applicationParamsSchema,
                body: disbursementBodySchema,
                response: {
                    200: accountDetailResponseSchema,
                    400: errorResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                    404: errorResponseSchema,
                    409: errorResponseSchema,
                },
            },
        },
        async (request) => ({
            account: await PersonalLoanAccountRepository.createFromApprovedApplication(
                request.params.id,
                request.body,
                request.session.userId!,
            ),
        }),
    );

    typedApp.get<{ Querystring: PersonalLoanAccountListQuerystring }>(
        "/personal-loan-accounts",
        {
            preHandler: [authenticate, requirePermission("personal_loans.read")],
            schema: {
                tags: ["Personal loan accounts"],
                summary: "List personal loan accounts",
                description: "Lists persisted accounts with balances calculated from their installment and repayment rows.",
                querystring: accountListQuerySchema,
                response: {
                    200: accountListResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                },
            },
        },
        async (request) => {
            const page = request.query.page ?? 1;
            const limit = request.query.limit ?? 25;
            const result = await PersonalLoanAccountRepository.findAll({
                ...request.query,
                ...(request.session.agentLogin ? { agentId: request.session.userId! } : {}),
                page,
                limit,
            });
            return { ...result, page, limit };
        },
    );

    typedApp.get<{ Querystring: PersonalLoanCollectionQuerystring }>(
        "/personal-loan-collections",
        {
            preHandler: [authenticate, requirePermission("collections.read")],
            schema: {
                tags: ["Personal loan accounts"],
                summary: "List personal loan installments for collection",
                description:
                    "Returns persisted personal-loan installments with date, status, branch and pagination filters and totals for the full filtered result.",
                querystring: collectionQuerySchema,
                response: {
                    200: collectionInstallmentsResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                },
            },
        },
        async (request) => {
            const query: PersonalLoanCollectionQuery = {
                fromDate: request.query.from_date,
                toDate: request.query.to_date,
                search: request.query.search,
                status: request.query.status ?? "all",
                page: request.query.page ?? 1,
                limit: request.query.limit ?? 50,
            };
            const result = await PersonalLoanAccountRepository.findCollectionInstallments(query);
            return { ...result, page: query.page, limit: query.limit };
        },
    );

    typedApp.get<{ Querystring: { from_date?: string; to_date?: string; page?: number; limit?: number } }>(
        "/personal-loan-repayments",
        {
            preHandler: [authenticate, requirePermission("collections.read")],
            schema: {
                tags: ["Personal loan accounts"],
                summary: "List recorded personal loan repayments",
                description:
                    "Returns persisted repayment transactions with date filters and pagination. Receipt and payment status match the transaction ledger; no separate verification workflow is implied.",
                querystring: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                        from_date: { type: "string", format: "date" },
                        to_date: { type: "string", format: "date" },
                        page: { type: "integer", minimum: 1, default: 1 },
                        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
                    },
                },
                response: {
                    200: collectionRepaymentsResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                },
            },
        },
        async (request) => {
            const page = request.query.page ?? 1;
            const limit = request.query.limit ?? 50;
            const result = await PersonalLoanAccountRepository.findRepayments({
                fromDate: request.query.from_date,
                toDate: request.query.to_date,
                page,
                limit,
            });
            return { ...result, page, limit };
        },
    );

    typedApp.get(
        "/personal-loan-accounts/overdue",
        {
            preHandler: [authenticate, requirePermission("personal_loans.read")],
            schema: {
                tags: ["Personal loan accounts"],
                summary: "List overdue personal loan accounts",
                description: "Returns accounts with unpaid installments past their due date, with overdue amounts derived from schedule rows.",
                response: {
                    200: overdueListResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                },
            },
        },
        async () => ({
            data: await PersonalLoanAccountRepository.findOverdue(),
        }),
    );

    typedApp.get<{ Params: { id: string } }>(
        "/personal-loan-accounts/:id",
        {
            preHandler: [authenticate, requirePermission("personal_loans.read")],
            schema: {
                tags: ["Personal loan accounts"],
                summary: "Get a personal loan account",
                description: "Returns the persisted installment schedule and newest-first repayment ledger for an account number.",
                params: accountParamsSchema,
                response: {
                    200: accountDetailResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                    404: errorResponseSchema,
                },
            },
        },
        async (request, reply) => {
            const account = await PersonalLoanAccountRepository.findById(
                request.params.id, request.session.agentLogin ? request.session.userId : undefined,
            );
            if (!account) {
                return reply.status(404).send({
                    statusCode: 404,
                    code: "NOT_FOUND",
                    error: "Not Found",
                    message: "Personal loan account not found",
                });
            }
            return { account };
        },
    );

    typedApp.post<{ Params: { id: string }; Body: PersonalLoanRepaymentBody }>(
        "/personal-loan-accounts/:id/repayments",
        {
            preHandler: [authenticate, requirePanel, requirePermission("collections.record")],
            schema: {
                tags: ["Personal loan accounts"],
                summary: "Record a personal loan repayment",
                description: "Allocates the exact payment to the oldest outstanding installments and stores the payment and receiving-user audit data atomically.",
                params: accountParamsSchema,
                body: repaymentBodySchema,
                response: {
                    200: accountDetailResponseSchema,
                    400: errorResponseSchema,
                    401: errorResponseSchema,
                    403: errorResponseSchema,
                    404: errorResponseSchema,
                    409: errorResponseSchema,
                },
            },
        },
        async (request) => ({
            account: await PersonalLoanAccountRepository.recordRepayment(
                request.params.id,
                request.body,
                request.session.userId!,
            ),
        }),
    );

    const collectorAccess = [requireRole("admin"), requirePanel];
    typedApp.get("/mobile-payments/collectors", {
        preHandler: collectorAccess,
        schema: { tags: ["Personal loan accounts"], summary: "List eligible Android EMI collectors" },
    }, async () => ({ data: await MobilePaymentRepository.collectors() }));

    typedApp.put<{ Params: { id: string }; Body: { collectorId: string | null } }>(
        "/personal-loan-accounts/:id/collector", {
            preHandler: collectorAccess,
            schema: {
                tags: ["Personal loan accounts"], summary: "Assign or remove the mobile collector for one loan",
                params: accountParamsSchema,
                body: {
                    type: "object", additionalProperties: false, required: ["collectorId"],
                    properties: { collectorId: { type: ["string", "null"], format: "uuid" } },
                },
            },
        },
        async request => MobilePaymentRepository.assignCollector(request.params.id, request.body.collectorId),
    );

    const agentPaymentAccess = [
        requireRole("employee"), requirePermission("personal_loans.read"),
        requirePermission("mobile_payments.submit", "collections.record"),
    ];
    const reviewerAccess = [authenticate, requirePanel, requirePermission("mobile_payments.review")];
    const mobilePaymentQuery = {
        type: "object",
        additionalProperties: false,
        properties: {
            page: { type: "integer", minimum: 1, maximum: 1000000 },
            status: { type: "string", enum: ["Pending", "Accepted", "Rejected"] },
            search: { type: "string", maxLength: 100 },
        },
    } as const;
    typedApp.post<{ Params: { id: string }; Body: MobilePaymentInput }>(
        "/personal-loan-accounts/:id/mobile-payments",
        {
            preHandler: agentPaymentAccess,
            schema: {
                tags: ["Mobile loan agent"], summary: "Submit a payment for panel review",
                params: accountParamsSchema,
                body: {
                    ...repaymentBodySchema,
                    required: [...repaymentBodySchema.required, "requestKey"],
                    properties: {
                        ...repaymentBodySchema.properties,
                        requestKey: { type: "string", pattern: "^[a-zA-Z0-9_-]{12,100}$" },
                    },
                },
            },
        },
        async request => MobilePaymentRepository.submit(request.params.id, request.body, request.session.userId!),
    );
    typedApp.get<{ Querystring: MobilePaymentQuery }>("/mobile-payments/mine", {
        preHandler: agentPaymentAccess,
        schema: { tags: ["Mobile loan agent"], summary: "List my submitted payments", querystring: mobilePaymentQuery },
    }, async request => MobilePaymentRepository.list(request.query, request.session.userId!));
    typedApp.get<{ Querystring: MobilePaymentQuery }>("/mobile-payments", {
        preHandler: reviewerAccess,
        schema: { tags: ["Personal loan accounts"], summary: "List mobile payments for review", querystring: mobilePaymentQuery },
    }, async request => MobilePaymentRepository.list(request.query));
    typedApp.post<{ Params: { id: string }; Body: { decision: "Accepted" | "Rejected"; reason?: string } }>(
        "/mobile-payments/:id/review", {
            preHandler: reviewerAccess,
            schema: {
                tags: ["Personal loan accounts"], summary: "Accept or reject a pending mobile payment",
                params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } },
                body: {
                    type: "object", additionalProperties: false, required: ["decision"],
                    properties: {
                        decision: { type: "string", enum: ["Accepted", "Rejected"] },
                        reason: { type: "string", maxLength: 500 },
                    },
                },
            },
        },
        async request => MobilePaymentRepository.review(
            request.params.id, request.body.decision, request.session.userId!, request.body.reason,
        ),
    );

    typedApp.get(
        "/personal-loan-upi-payments",
        {
            preHandler: [authenticate, requirePermission("personal_loans.upi_claims.review")],
            schema: {
                tags: ["Personal loan accounts"],
                summary: "List pending member UPI payment claims",
            },
        },
        async () => ({
            data: await ManualUpiPaymentRepository.listPending(200),
        }),
    );

    typedApp.post<{ Params: { id: string } }>(
        "/personal-loan-upi-payments/:id/verify",
        {
            preHandler: [authenticate, requirePermission("personal_loans.upi_claims.review")],
            schema: {
                tags: ["Personal loan accounts"],
                summary: "Verify a member UPI payment claim",
            },
        },
        async (request, reply) => {
            try {
                const claim = await ManualUpiPaymentRepository.verify(
                    request.params.id,
                    request.session.userId!,
                );
                return reply.send({ claim });
            } catch (error) {
                if (
                    error instanceof Error &&
                    "statusCode" in error &&
                    typeof (error as { statusCode?: unknown }).statusCode === "number"
                ) {
                    const statusError = error as Error & { statusCode: number };
                    return reply.status(statusError.statusCode).send({ error: statusError.message });
                }
                throw error;
            }
        },
    );

    typedApp.post<{ Params: { id: string }; Body: { reason: string } }>(
        "/personal-loan-upi-payments/:id/reject",
        {
            preHandler: [authenticate, requirePermission("personal_loans.upi_claims.review")],
            schema: {
                tags: ["Personal loan accounts"],
                summary: "Reject a member UPI payment claim",
                body: {
                    type: "object",
                    additionalProperties: false,
                    required: ["reason"],
                    properties: { reason: { type: "string", minLength: 1, maxLength: 2000 } },
                },
            },
        },
        async (request, reply) => {
            try {
                const claim = await ManualUpiPaymentRepository.reject(
                    request.params.id,
                    request.session.userId!,
                    request.body.reason,
                );
                return reply.send({ claim });
            } catch (error) {
                if (
                    error instanceof Error &&
                    "statusCode" in error &&
                    typeof (error as { statusCode?: unknown }).statusCode === "number"
                ) {
                    const statusError = error as Error & { statusCode: number };
                    return reply.status(statusError.statusCode).send({ error: statusError.message });
                }
                throw error;
            }
        },
    );

    await personalLoanAgentRoutes(app);
}
