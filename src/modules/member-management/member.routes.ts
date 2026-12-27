import type { FastifyInstance } from "fastify";
import { authenticate, requirePermission, requireRole } from "../auth/auth.middleware";
import {
    closeMemberFileStorage,
    createMemberFileDownload,
    createMemberFileUpload,
    validateMemberFileReferences,
} from "./member-file-storage";
import {
    MemberDeletionConflictError,
    MemberRepository,
} from "./member.repository";
import { MemberPortalRepository } from "./member-portal.repository";
import { ManualUpiPaymentRepository } from "../personal-loan-management/manual-upi-payment.repository";
import {
    createMemberBodySchema,
    memberFileDownloadQuerySchema,
    memberFileDownloadResponseSchema,
    memberFileUploadBodySchema,
    memberFileUploadResponseSchema,
    memberIdParamsSchema,
    memberListQuerySchema,
    memberListResponseSchema,
    memberRegistrationAgentsResponseSchema,
    memberSearchBodySchema,
    memberSearchResponseSchema,
    updateMemberBodySchema,
} from "./member.schemas";
import type {
    CreateMemberInput,
    MemberListQuery,
    MemberSearchQuery,
    UpdateMemberInput,
} from "./member.types";

interface MemberIdParams {
    id: string;
}

interface MemberFileUploadBody {
    category: "image" | "document";
    content_type: string;
    content_length: number;
}

interface MemberFileDownloadQuery {
    key: string;
    inline?: boolean;
}

function isFutureDate(date: string): boolean {
    return date > new Date().toISOString().slice(0, 10);
}

function hasFutureBirthDate(
    input: CreateMemberInput | UpdateMemberInput,
): boolean {
    return Boolean(input.date_of_birth && isFutureDate(input.date_of_birth));
}

export async function memberRoutes(app: FastifyInstance): Promise<void> {
    app.addHook("onClose", async () => {
        closeMemberFileStorage();
    });

    app.get(
        "/member-portal/dashboard",
        {
            preHandler: [authenticate, requireRole("member")],
            schema: {
                summary: "Get the signed-in member's portal dashboard",
                description:
                    "Returns only the authenticated member's own profile summary, loan applications, accounts, installments, and repayment history. Sensitive identity, bank, and private file data are excluded.",
                tags: ["Member portal"],
                security: [{ sessionCookie: [] }],
            },
        },
        async (request, reply) => {
            const dashboard = await MemberPortalRepository.getDashboard(
                request.session.userId!,
            );
            if (!dashboard) {
                return reply.status(404).send({ error: "Member account not found" });
            }
            return reply.send(dashboard);
        },
    );

    app.get(
        "/member-portal/upi-payment/config",
        {
            preHandler: [authenticate, requireRole("member")],
            schema: {
                summary: "Get the configured member UPI payment details",
                tags: ["Member portal"],
            },
        },
        async (_request, reply) => {
            const upiId = process.env.PAYMENT_UPI_ID?.trim();
            const payeeName = process.env.PAYMENT_UPI_NAME?.trim();
            if (!upiId || !payeeName) {
                return reply.status(503).send({
                    error: "UPI payment is not configured. Set PAYMENT_UPI_ID and PAYMENT_UPI_NAME.",
                });
            }
            return reply.send({ upiId, payeeName });
        },
    );

    app.post<{
        Body: {
            accountNumber: string;
            amount: number;
            installmentNumber?: number;
            utr: string;
            payerUpiId?: string;
            payerName?: string;
            memberNote?: string;
        };
    }>(
        "/member-portal/upi-payments",
        {
            preHandler: [authenticate, requireRole("member")],
            schema: {
                summary: "Submit a manual UPI payment claim",
                description:
                    "Records a member-selected installment and amount. Partial payments are allowed; any amount beyond that installment is allocated to subsequent installments when verified.",
                tags: ["Member portal"],
            },
        },
        async (request, reply) => {
            try {
                const claim = await ManualUpiPaymentRepository.submit(
                    request.session.userId!,
                    request.body,
                );
                return reply.status(201).send({ claim });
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

    app.get(
        "/member-portal/upi-payments",
        {
            preHandler: [authenticate, requireRole("member")],
            schema: {
                summary: "List the signed-in member's manual UPI payment claims",
                tags: ["Member portal"],
            },
        },
        async (request) => ({
            data: await ManualUpiPaymentRepository.listForMember(
                request.session.userId!,
            ),
        }),
    );

    app.post<{ Body: MemberFileUploadBody }>(
        "/members/files/upload",
        {
            preHandler: requirePermission("member_files.upload"),
            schema: {
                summary: "Request a member file upload",
                description:
                    "Creates a short-lived upload form for a member photograph or document.",
                tags: ["Member management"],
                body: memberFileUploadBodySchema,
                response: { 200: memberFileUploadResponseSchema },
            },
        },
        async (req, reply) => {
            const upload = await createMemberFileUpload(req.body);
            return reply.send(upload);
        },
    );

    app.get<{ Params: MemberIdParams; Querystring: MemberFileDownloadQuery }>(
        "/members/:id/files/download",
        {
            preHandler: requirePermission("member_files.download"),
            schema: {
                summary: "Request a member file download",
                description:
                    "Creates a short-lived download URL for a file already referenced by the member.",
                tags: ["Member management"],
                params: memberIdParamsSchema,
                querystring: memberFileDownloadQuerySchema,
                response: { 200: memberFileDownloadResponseSchema },
            },
        },
        async (req, reply) => {
            const member = await MemberRepository.findById(req.params.id);
            if (!member) {
                return reply.status(404).send({ error: "Member not found" });
            }

            const key = req.query.key;
            const isReferenced =
                member.photograph_reference === key ||
                member.id_proof_reference === key ||
                member.kyc_document_references?.includes(key);
            if (!isReferenced) {
                return reply.status(404).send({ error: "Member file not found" });
            }

            return reply.send(await createMemberFileDownload(key, req.query.inline));
        },
    );

    app.post<{ Body: CreateMemberInput }>(
        "/members",
        {
            preHandler: requirePermission("members.create"),
            schema: {
                summary: "Register a member",
                description:
                    "Registers an active member by default. Older clients sending draft also use direct registration.",
                tags: ["Member management"],
                body: createMemberBodySchema,
            },
        },
        async (req, reply) => {
            if (hasFutureBirthDate(req.body)) {
                return reply
                    .status(400)
                    .send({ error: "Birth dates cannot be in the future" });
            }

            const actorId = req.session.userId;
            if (!actorId) {
                return reply.status(401).send({ error: "Not authenticated" });
            }

            await validateMemberFileReferences(req.body);
            try {
                const member = await MemberRepository.create(req.body, actorId);
                return reply.status(201).send({ member });
            } catch (error) {
                if (error instanceof Error && "code" in error && error.code === "23514"
                    && "constraint" in error && (
                        error.constraint === "users_member_status_check"
                        || error.constraint === "users_registration_status_check"
                    )) {
                    req.log.error(
                        { constraint: error.constraint },
                        "Member registration blocked. Check migration 044_direct_member_activation.",
                    );
                    return reply.status(503).send({
                        error: "Member registration needs a database update. Please contact your administrator.",
                    });
                }
                throw error;
            }
        },
    );

    app.get(
        "/members/registration-agents",
        {
            preHandler: requirePermission("members.create"),
            schema: {
                summary: "List employee registration agents",
                description: "Returns active employees available for member registration attribution.",
                tags: ["Member management"],
                response: { 200: memberRegistrationAgentsResponseSchema },
            },
        },
        async () => ({ data: await MemberRepository.listRegistrationAgents() }),
    );

    app.get<{ Querystring: MemberListQuery }>(
        "/members",
        {
            preHandler: requirePermission("members.read"),
            schema: {
                summary: "List members",
                description:
                    "Returns a paginated member summary only. Fetch a full profile from GET /members/{id} when a member is opened.",
                tags: ["Member management"],
                querystring: memberListQuerySchema,
                response: { 200: memberListResponseSchema },
            },
        },
        async (req) => {
            const page = req.query.page ?? 1;
            const limit = req.query.limit ?? 20;
            const { members, total } = await MemberRepository.findPage(page, limit);

            return {
                data: members,
                page,
                limit,
                total,
                total_pages: Math.ceil(total / limit),
            };
        },
    );

    app.post<{ Body: MemberSearchQuery }>(
        "/members/search",
        {
            preHandler: requirePermission("members.read"),
            schema: {
                summary: "Search members",
                description:
                    "Returns a paginated, lightweight member summary for search and selection. Fetch the full profile from GET /members/{id} after selection.",
                tags: ["Member management"],
                body: memberSearchBodySchema,
                response: { 200: memberSearchResponseSchema },
            },
        },
        async (req) => {
            const page = req.body.page ?? 1;
            const limit = req.body.limit ?? 12;
            const { members, total } = await MemberRepository.searchPage(
                page,
                limit,
                req.body.q ?? "",
            );

            return {
                data: members,
                page,
                limit,
                total,
                total_pages: Math.ceil(total / limit),
            };
        },
    );

    app.get<{ Params: MemberIdParams }>(
        "/members/:id",
        {
            preHandler: requirePermission("members.read"),
            schema: {
                summary: "Get a member",
                tags: ["Member management"],
                params: memberIdParamsSchema,
            },
        },
        async (req, reply) => {
            const member = await MemberRepository.findById(req.params.id);
            if (!member) {
                return reply.status(404).send({ error: "Member not found" });
            }

            return reply.send({ member });
        },
    );

    app.delete<{ Params: MemberIdParams }>(
        "/members/:id",
        {
            preHandler: requirePermission("members.deactivate"),
            schema: {
                summary: "Permanently delete a member",
                description:
                    "Permanently deletes the member, linked credit-bureau checks, and unreferenced uploaded files. This action cannot be undone and is restricted to administrators.",
                tags: ["Member management"],
                params: memberIdParamsSchema,
                response: {
                    204: {
                        type: "null",
                        description: "Member and associated records were permanently deleted.",
                    },
                    404: {
                        type: "object",
                        description: "No registered member was found for this ID.",
                        required: ["error"],
                        properties: { error: { type: "string" } },
                    },
                    409: {
                        type: "object",
                        description: "Linked records prevent permanent deletion.",
                        required: ["error"],
                        properties: { error: { type: "string" } },
                    },
                },
            },
        },
        async (req, reply) => {
            try {
                const deleted = await MemberRepository.deletePermanently(req.params.id);
                if (!deleted) {
                    return reply.status(404).send({ error: "Member not found" });
                }
                return reply.status(204).send();
            } catch (error) {
                if (error instanceof MemberDeletionConflictError) {
                    return reply.status(409).send({ error: error.message });
                }
                throw error;
            }
        },
    );

    app.patch<{ Params: MemberIdParams; Body: UpdateMemberInput }>(
        "/members/:id",
        {
            preHandler: requirePermission("members.update"),
            schema: {
                summary: "Update a member",
                description:
                    "Updates the supplied fields across their corresponding member registration sections.",
                tags: ["Member management"],
                params: memberIdParamsSchema,
                body: updateMemberBodySchema,
            },
        },
        async (req, reply) => {
            if (hasFutureBirthDate(req.body)) {
                return reply
                    .status(400)
                    .send({ error: "Birth dates cannot be in the future" });
            }

            const actorId = req.session.userId;
            if (!actorId) {
                return reply.status(401).send({ error: "Not authenticated" });
            }

            await validateMemberFileReferences(req.body);

            const member = await MemberRepository.update(
                req.params.id,
                req.body,
                actorId,
            );
            if (!member) {
                return reply.status(404).send({ error: "Member not found" });
            }

            return reply.send({ member });
        },
    );
}
