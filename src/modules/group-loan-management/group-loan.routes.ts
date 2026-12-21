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
            preHandler: [authenticate, requirePermission("members.read")],
        },
        async () => ({ data: await GroupLoanRepository.listAvailableMembers() }),
    );

    app.get(
        "/group-loan-groups",
        {
            preHandler: [authenticate, requirePermission("members.read")],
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
            preHandler: [authenticate, requirePermission("members.create")],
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
            preHandler: [authenticate, requirePermission("members.read")],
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
            preHandler: [authenticate, requirePermission("personal_loans.read")],
        },
        async () => ({ data: await GroupLoanRepository.listAccounts(false) }),
    );

    app.get(
        "/group-loans/overdue",
        {
            preHandler: [authenticate, requirePermission("personal_loans.read")],
        },
        async () => ({ data: await GroupLoanRepository.listAccounts(true) }),
    );

    app.get<{ Params: { id: string } }>(
        "/group-loans/:id",
        {
            preHandler: [authenticate, requirePermission("personal_loans.read")],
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
        };
    }>(
        "/group-loans/:id/repayments",
        {
            preHandler: [authenticate, requirePermission("personal_loans.update")],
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
            preHandler: [authenticate, requirePermission("personal_loans.read")],
        },
        async () => ({ data: await GroupLoanRepository.listApplications() }),
    );

    app.get<{ Params: { id: string } }>(
        "/group-loan-applications/:id",
        {
            preHandler: [authenticate, requirePermission("personal_loans.read")],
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
                [key: string]: unknown;
            };
            status: "Draft" | "Pending Verification";
        };
    }>(
        "/group-loan-applications",
        {
            preHandler: [authenticate, requirePermission("personal_loans.create")],
        },
        async (request, reply) => {
            try {
                const application = await GroupLoanRepository.createApplication({
                    groupId: request.body.application.groupId ?? request.body.application.memberId!,
                    leaderMemberId: (
                        request.body.application.group as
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
}
