import type { FastifyInstance } from "fastify";
import { authenticate, requirePermission } from "../auth/auth.middleware";
import { GroupLoanRepository, GroupLoanError } from "./group-loan.repository";

function errorReply(reply: any, error: unknown) {
    if (error instanceof GroupLoanError) {
        return reply.status(error.statusCode).send({ error: error.message });
    }
    throw error;
}

export async function groupLoanRoutes(app: FastifyInstance): Promise<void> {
    app.get(
        "/group-loan-groups/members",
        {
            preHandler: [
                authenticate,
                requirePermission("members.read"),
                requirePermission("group_loans.create"),
            ],
        },
        async () => ({ data: await GroupLoanRepository.listAvailableMembers() }),
    );

    app.get(
        "/group-loan-groups",
        {
            preHandler: [authenticate, requirePermission("group_loans.read")],
        },
        async () => ({ data: await GroupLoanRepository.listGroups() }),
    );

    app.post<{
        Body: {
            name: string;
            branchId: string;
            meetingDay: string;
            formedOn: string;
            memberIds: string[];
            leaderMemberId?: string;
            treasurerMemberId?: string;
            center?: string;
            meetingTime?: string;
            meetingPlace?: string;
            assignedAgentId?: string;
            assignedAgentName?: string;
        };
    }>(
        "/group-loan-groups",
        {
            preHandler: [authenticate, requirePermission("group_loans.create")],
        },
        async (request, reply) => {
            try {
                const group = await GroupLoanRepository.createGroup({
                    ...request.body,
                    actorId: request.session.userId!,
                });
                return reply.status(201).send({ group });
            } catch (error) {
                return errorReply(reply, error);
            }
        },
    );

    app.get<{ Params: { id: string } }>(
        "/group-loan-groups/:id",
        {
            preHandler: [authenticate, requirePermission("group_loans.read")],
        },
        async (request, reply) => {
            const group = await GroupLoanRepository.getGroup(request.params.id);
            if (!group) return reply.status(404).send({ error: "Group not found" });
            return reply.send({ group });
        },
    );

    app.get(
        "/group-loans",
        {
            preHandler: [authenticate, requirePermission("group_loans.read")],
        },
        async () => ({ data: await GroupLoanRepository.listAccounts(false) }),
    );

    app.get(
        "/group-loans/overdue",
        {
            preHandler: [authenticate, requirePermission("group_loans.read")],
        },
        async () => ({ data: await GroupLoanRepository.listAccounts(true) }),
    );

    app.get<{ Params: { id: string } }>(
        "/group-loans/:id",
        {
            preHandler: [authenticate, requirePermission("group_loans.read")],
        },
        async (request, reply) => {
            const result = await GroupLoanRepository.getAccount(request.params.id);
            if (!result) return reply.status(404).send({ error: "Group loan account not found" });
            return reply.send(result);
        },
    );

    app.post<{
        Params: { id: string };
        Body: {
            amount: number;
            paymentMethod: "Cash" | "Bank transfer" | "UPI" | "Cheque";
            reference?: string;
            notes?: string;
            idempotencyKey: string;
        };
    }>(
        "/group-loans/:id/repayments",
        {
            preHandler: [authenticate, requirePermission("group_loans.collect")],
            schema: {
                body: {
                    type: "object",
                    required: ["amount", "paymentMethod", "idempotencyKey"],
                    properties: {
                        amount: { type: "number", exclusiveMinimum: 0 },
                        paymentMethod: {
                            type: "string",
                            enum: ["Cash", "Bank transfer", "UPI", "Cheque"],
                        },
                        reference: { type: "string", maxLength: 200 },
                        notes: { type: "string", maxLength: 2000 },
                        idempotencyKey: { type: "string", format: "uuid" },
                    },
                    additionalProperties: false,
                },
            },
        },
        async (request, reply) => {
            try {
                const account = await GroupLoanRepository.recordRepayment(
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

    app.get(
        "/group-loan-applications",
        {
            preHandler: [authenticate, requirePermission("group_loans.read")],
        },
        async () => ({ data: await GroupLoanRepository.listApplications() }),
    );

    app.get<{ Params: { id: string } }>(
        "/group-loan-applications/:id",
        {
            preHandler: [authenticate, requirePermission("group_loans.read")],
        },
        async (request, reply) => {
            const application = await GroupLoanRepository.getApplication(request.params.id);
            if (!application) return reply.status(404).send({ error: "Group loan application not found" });
            return reply.send({ application });
        },
    );

    app.post<{
        Body: {
            application: {
                groupId?: string;
                memberId?: string;
                requestedAmount: number;
                purpose: string;
                applicationDate: string;
                assignedEmployee: string;
                group?: { leaderId?: string };
                [key: string]: unknown;
            };
            status: "Draft" | "Pending Verification";
        };
    }>(
        "/group-loan-applications",
        {
            preHandler: [authenticate, requirePermission("group_loans.create")],
        },
        async (request, reply) => {
            try {
                const application = await GroupLoanRepository.createApplication({
                    groupId: request.body.application.groupId ?? request.body.application.memberId!,
                    leaderMemberId: (
                        request.body.application.group as
                            { leaderId?: string; members?: Array<{ id: string }> } | undefined
                        )?.leaderId
                        ?? (request.body.application.group as
                            { members?: Array<{ id: string }> } | undefined
                        )?.members?.[0]?.id,
                    requestedAmount: request.body.application.requestedAmount,
                    purpose: request.body.application.purpose,
                    applicationDate: request.body.application.applicationDate,
                    assignedEmployee: request.body.application.assignedEmployee,
                    applicationData: request.body.application,
                    status: request.body.status,
                    actorId: request.session.userId!,
                });
                return reply.status(201).send({ application });
            } catch (error) {
                return errorReply(reply, error);
            }
        },
    );

    app.patch<{
        Params: { id: string };
        Body: {
            application: {
                groupId?: string;
                memberId?: string;
                requestedAmount: number;
                purpose: string;
                applicationDate: string;
                assignedEmployee: string;
                group?: { leaderId?: string; members?: Array<{ id: string }> };
                [key: string]: unknown;
            };
            status: "Draft" | "Pending Verification";
        };
    }>(
        "/group-loan-applications/:id",
        {
            preHandler: [authenticate, requirePermission("group_loans.create")],
            schema: {
                summary: "Update or submit a saved group-loan draft",
                description:
                    "Only a Draft owned by the authenticated user can be edited. Save as Draft or submit for Pending Verification; submitted applications cannot be edited through this endpoint.",
                params: {
                    type: "object",
                    required: ["id"],
                    properties: { id: { type: "string", minLength: 1 } },
                },
                body: {
                    type: "object",
                    required: ["application", "status"],
                    properties: {
                        application: {
                            type: "object",
                            required: [
                                "requestedAmount",
                                "purpose",
                                "applicationDate",
                                "assignedEmployee",
                            ],
                            properties: {
                                groupId: { type: "string" },
                                memberId: { type: "string" },
                                requestedAmount: { type: "number" },
                                purpose: { type: "string" },
                                applicationDate: { type: "string", format: "date" },
                                assignedEmployee: { type: "string" },
                            },
                            additionalProperties: true,
                        },
                        status: { type: "string", enum: ["Draft", "Pending Verification"] },
                    },
                    additionalProperties: false,
                },
            },
        },
        async (request, reply) => {
            try {
                const application = await GroupLoanRepository.updateDraft(
                    request.params.id,
                    {
                        groupId: request.body.application.groupId ?? request.body.application.memberId!,
                        leaderMemberId: request.body.application.group?.leaderId
                            ?? request.body.application.group?.members?.[0]?.id,
                        requestedAmount: request.body.application.requestedAmount,
                        purpose: request.body.application.purpose,
                        applicationDate: request.body.application.applicationDate,
                        assignedEmployee: request.body.application.assignedEmployee,
                        applicationData: request.body.application,
                        status: request.body.status,
                    },
                    request.session.userId!,
                );
                return reply.send({ application });
            } catch (error) {
                return errorReply(reply, error);
            }
        },
    );

    app.post<{
        Params: { id: string };
        Body: { decision: "pass" | "return"; note?: string };
    }>(
        "/group-loan-applications/:id/verify",
        {
            preHandler: [authenticate, requirePermission("group_loans.verify")],
            schema: {
                body: {
                    type: "object",
                    required: ["decision"],
                    properties: {
                        decision: { type: "string", enum: ["pass", "return"] },
                        note: { type: "string", maxLength: 2000 },
                    },
                    additionalProperties: false,
                },
            },
        },
        async (request, reply) => {
            try {
                const application = await GroupLoanRepository.transitionApplication(
                    request.params.id,
                    "verify",
                    request.body,
                    request.session.userId!,
                );
                return reply.send({ application });
            } catch (error) {
                return errorReply(reply, error);
            }
        },
    );

    app.post<{
        Params: { id: string };
        Body: { decision: "accept" | "reject"; note?: string };
    }>(
        "/group-loan-applications/:id/decision",
        {
            preHandler: [authenticate, requirePermission("group_loans.approve")],
            schema: {
                summary: "Accept or reject a verified group-loan application",
                description: "Decisions are allowed only after the application passes verification and reaches Pending Approval.",
                body: {
                    type: "object",
                    required: ["decision"],
                    properties: {
                        decision: { type: "string", enum: ["accept", "reject"] },
                        note: { type: "string", maxLength: 2000 },
                    },
                    additionalProperties: false,
                },
            },
        },
        async (request, reply) => {
            try {
                const application = await GroupLoanRepository.transitionApplication(
                    request.params.id,
                    "decision",
                    request.body,
                    request.session.userId!,
                );
                return reply.send({ application });
            } catch (error) {
                return errorReply(reply, error);
            }
        },
    );

    app.post<{
        Params: { id: string };
        Body: { disbursementDate?: string };
    }>(
        "/group-loan-applications/:id/disburse",
        {
            preHandler: [authenticate, requirePermission("group_loans.disburse")],
            schema: {
                body: {
                    type: "object",
                    properties: {
                        disbursementDate: { type: "string", format: "date" },
                    },
                    additionalProperties: false,
                },
            },
        },
        async (request, reply) => {
            try {
                const account = await GroupLoanRepository.disburseApplication(
                    request.params.id,
                    request.body.disbursementDate,
                    request.session.userId!,
                );
                return reply.send({ account });
            } catch (error) {
                return errorReply(reply, error);
            }
        },
    );
}
