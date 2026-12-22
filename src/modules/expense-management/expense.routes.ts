import type { FastifyInstance } from "fastify";
import { requirePermission } from "../auth/auth.middleware";
import {
    createExpenseReceiptDownload,
    createExpenseReceiptUpload,
    closeExpenseReceiptStorage,
    ExpenseReceiptStorageError,
    validateExpenseReceiptObject,
} from "./expense-receipt-storage";
import {
    ExpenseManagementError,
    ExpenseRepository,
} from "./expense.repository";
import {
    expenseApprovalListResponseSchema,
    expenseApprovalQuerySchema,
    expenseApprovalSummaryResponseSchema,
    expenseCategoryListResponseSchema,
    expenseCategoryIdParamsSchema,
    expenseCategoryInputSchema,
    expenseCategoryUpdateSchema,
    expenseDecisionSchema,
    expenseDetailResponseSchema,
    expenseErrorResponseSchema,
    expenseIdParamsSchema,
    expenseInputSchema,
    expenseListQuerySchema,
    expenseListResponseSchema,
    expenseReceiptDownloadResponseSchema,
    expenseReceiptUploadBodySchema,
    expenseReceiptUploadResponseSchema,
    expenseResponseSchema,
    expenseSummaryResponseSchema,
    expenseUpdateSchema,
    expenseRecurringInputSchema,
    expenseRecurringStatusSchema,
    expensePaymentInputSchema,
    expensePaymentListResponseSchema,
    expenseReportQuerySchema,
    expenseReportResponseSchema,
} from "./expense.schemas";
import type {
    ExpenseCategoryInput,
    ExpenseCategoryUpdate,
    ExpenseApprovalQuery,
    ExpenseDecisionInput,
    ExpenseInput,
    ExpenseListQuery,
    ExpenseReceiptUploadInput,
    ExpensePaymentInput,
    ExpenseReportId,
    ExpenseReportQuery,
    RecurringExpenseInput,
    RecurringExpenseStatus,
} from "./expense.types";

interface ExpenseIdParams {
    id: string;
}

function actorIdOrReply(
    userId: string | undefined,
    reply: {
        status: (code: number) => {
            send: (body: { error: string }) => unknown;
        };
    },
): string | unknown {
    return userId ?? reply.status(401).send({ error: "Not authenticated" });
}

function uploadFileName(fileName: string): string {
    const cleanName = fileName.trim().replaceAll("\\", "/").split("/").at(-1)?.trim();
    if (!cleanName || cleanName === "." || cleanName === "..") {
        throw new ExpenseManagementError("A valid receipt file name is required.", 400);
    }
    return cleanName;
}

function validateFileExtension(fileName: string, contentType: string): void {
    const extension = fileName.toLowerCase().split(".").at(-1);
    const valid =
        (contentType === "application/pdf" && extension === "pdf") ||
        (contentType === "image/jpeg" && (extension === "jpg" || extension === "jpeg")) ||
        (contentType === "image/png" && extension === "png");
    if (!valid) {
        throw new ExpenseManagementError(
            "Receipt file name extension must match its PDF, JPG/JPEG, or PNG content type.",
            400,
        );
    }
}

function normalizeExpenseInput(input: ExpenseInput): ExpenseInput;
function normalizeExpenseInput(input: Partial<ExpenseInput>): Partial<ExpenseInput>;
function normalizeExpenseInput(
    input: Partial<ExpenseInput>,
): Partial<ExpenseInput> {
    const billFileName = input.billFileName?.trim();
    return {
        ...input,
        ...(input.branchId === "" ? { branchId: undefined } : {}),
        ...(billFileName ? { billFileName } : { billFileName: undefined }),
    };
}

function sendExpenseError(
    error: unknown,
    reply: {
        status: (code: number) => {
            send: (body: { error: string }) => unknown;
        };
    },
): unknown {
    if (
        error instanceof ExpenseManagementError ||
        error instanceof ExpenseReceiptStorageError
    ) {
        return reply.status(error.statusCode).send({ error: error.message });
    }
    if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "23505"
    ) {
        return reply.status(409).send({ error: "The expense record conflicts with an existing record." });
    }
    if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "23503"
    ) {
        return reply.status(400).send({ error: "A referenced category, branch, or account is unavailable." });
    }
    if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "23514"
    ) {
        return reply.status(400).send({ error: "The expense contains an invalid value." });
    }
    throw error;
}

async function validateReceiptForActor(
    actorId: string,
    input: Pick<ExpenseInput, "billFileKey" | "billFileName">,
    expenseNumber?: string,
): Promise<void> {
    if (Boolean(input.billFileKey) !== Boolean(input.billFileName)) {
        throw new ExpenseManagementError(
            "Receipt file key and file name must be provided together.",
            400,
        );
    }
    if (!input.billFileKey) return;
    const upload = await ExpenseRepository.availableReceipt(
        actorId,
        input.billFileKey,
        expenseNumber,
    );
    if (!upload) {
        throw new ExpenseManagementError(
            "The receipt upload is unavailable or has already been attached.",
            400,
        );
    }
    if (input.billFileName !== upload.original_file_name) {
        throw new ExpenseManagementError(
            "The receipt name must match the uploaded file.",
            400,
        );
    }
    await validateExpenseReceiptObject(
        upload.object_key,
        upload.content_type,
        Number(upload.content_length),
    );
}

export async function expenseManagementRoutes(app: FastifyInstance): Promise<void> {
    app.addHook("onClose", async () => {
        closeExpenseReceiptStorage();
    });

    app.get(
        "/expense-categories",
        {
            preHandler: requirePermission("expenses.categories.read"),
            schema: {
                summary: "List active expense categories",
                description:
                    "Returns the active categories initially configured for the expense module. Preview budgets and sample expense records are not included.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                response: {
                    200: expenseCategoryListResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                },
            },
        },
        async () => ExpenseRepository.listCategories(),
    );

    app.get(
        "/expense-categories/manage",
        {
            preHandler: requirePermission("expenses.categories.read"),
            schema: {
                summary: "List all expense categories and budgets",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                response: { 200: expenseCategoryListResponseSchema },
            },
        },
        async () => ExpenseRepository.listCategories(true),
    );

    app.get(
        "/expense-options",
        {
            preHandler: requirePermission("expenses.create"),
            schema: {
                summary: "List active expense categories and branches",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
            },
        },
        async () => ExpenseRepository.expenseOptions(),
    );

    app.post<{ Body: ExpenseCategoryInput }>(
        "/expense-categories",
        {
            preHandler: requirePermission("expenses.categories.create"),
            schema: {
                summary: "Create an expense category and budgets",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                body: expenseCategoryInputSchema,
                response: {
                    201: expenseCategoryListResponseSchema.items,
                    400: expenseErrorResponseSchema,
                    409: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            const actorId = actorIdOrReply(req.session.userId, reply);
            if (typeof actorId !== "string") return actorId;
            try {
                return reply.status(201).send(
                    await ExpenseRepository.createCategory(actorId, req.body),
                );
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );

    app.patch<{ Params: { id: string }; Body: ExpenseCategoryUpdate }>(
        "/expense-categories/:id",
        {
            preHandler: requirePermission("expenses.categories.update"),
            schema: {
                summary: "Update an expense category and budgets",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                params: expenseCategoryIdParamsSchema,
                body: expenseCategoryUpdateSchema,
                response: {
                    200: expenseCategoryListResponseSchema.items,
                    400: expenseErrorResponseSchema,
                    404: expenseErrorResponseSchema,
                    409: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            const actorId = actorIdOrReply(req.session.userId, reply);
            if (typeof actorId !== "string") return actorId;
            try {
                const category = await ExpenseRepository.updateCategory(
                    actorId,
                    req.params.id,
                    req.body,
                );
                if (!category) return reply.status(404).send({ error: "Expense category not found." });
                return category;
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );

    app.post<{ Params: { id: string } }>(
        "/expense-categories/:id/deactivate",
        {
            preHandler: requirePermission("expenses.categories.deactivate"),
            schema: {
                summary: "Deactivate an expense category",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                params: expenseCategoryIdParamsSchema,
                response: {
                    200: expenseCategoryListResponseSchema.items,
                    404: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            const actorId = actorIdOrReply(req.session.userId, reply);
            if (typeof actorId !== "string") return actorId;
            const category = await ExpenseRepository.deactivateCategory(actorId, req.params.id);
            if (!category) return reply.status(404).send({ error: "Active expense category not found." });
            return category;
        },
    );

    app.post<{ Body: ExpenseReceiptUploadInput }>(
        "/expenses/receipts/upload",
        {
            preHandler: requirePermission("expenses.create"),
            schema: {
                summary: "Create a private expense receipt upload",
                description:
                    "Creates a short-lived S3 upload for a PDF, JPG/JPEG, or PNG receipt. The returned key must be included with its original file name when creating or resubmitting the expense.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                body: expenseReceiptUploadBodySchema,
                response: {
                    200: expenseReceiptUploadResponseSchema,
                    400: expenseErrorResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                    503: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            const actorId = actorIdOrReply(req.session.userId, reply);
            if (typeof actorId !== "string") return actorId;
            try {
                const fileName = uploadFileName(req.body.file_name);
                validateFileExtension(fileName, req.body.content_type);
                const upload = await createExpenseReceiptUpload(req.body);
                await ExpenseRepository.registerReceiptUpload(actorId, {
                    key: upload.key,
                    contentType: req.body.content_type,
                    contentLength: req.body.content_length,
                    fileName,
                });
                return reply.send(upload);
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );

    app.get<{ Querystring: { search?: string } }>(
        "/recurring-expenses",
        {
            preHandler: requirePermission("expenses.recurring.read"),
            schema: {
                summary: "List recurring expense schedules",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                querystring: {
                    type: "object",
                    additionalProperties: false,
                    properties: { search: { type: "string", maxLength: 120 } },
                },
            },
        },
        async (req) => ExpenseRepository.listRecurring(req.query.search),
    );

    app.post<{ Body: RecurringExpenseInput }>(
        "/recurring-expenses",
        {
            preHandler: requirePermission("expenses.recurring.create"),
            schema: {
                summary: "Create a recurring expense schedule",
                description: "Creates a schedule only. It never approves or pays an expense; a due schedule must be manually generated into a Pending draft.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                body: expenseRecurringInputSchema,
                response: { 201: { type: "object" }, 400: expenseErrorResponseSchema },
            },
        },
        async (req, reply) => {
            const actorId = actorIdOrReply(req.session.userId, reply);
            if (typeof actorId !== "string") return actorId;
            try {
                const recurring = await ExpenseRepository.createRecurring(actorId, req.body);
                return reply.status(201).send(recurring);
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );

    app.patch<{ Params: { id: string }; Body: { status: RecurringExpenseStatus } }>(
        "/recurring-expenses/:id",
        {
            preHandler: requirePermission("expenses.recurring.update"),
            schema: {
                summary: "Pause or resume a recurring expense schedule",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } },
                body: expenseRecurringStatusSchema,
                response: { 200: { type: "object" }, 404: expenseErrorResponseSchema },
            },
        },
        async (req, reply) => {
            const recurring = await ExpenseRepository.updateRecurringStatus(
                req.params.id,
                req.body.status,
            );
            if (!recurring) return reply.status(404).send({ error: "Recurring expense not found." });
            return recurring;
        },
    );

    app.post<{ Params: { id: string } }>(
        "/recurring-expenses/:id/generate-draft",
        {
            preHandler: requirePermission("expenses.recurring.create"),
            schema: {
                summary: "Generate a Pending expense draft from a due schedule",
                description: "Requires an active due schedule. Creates a Pending expense, advances the next due date, and does not approve or pay the draft.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } },
                response: {
                    201: expenseResponseSchema,
                    400: expenseErrorResponseSchema,
                    404: expenseErrorResponseSchema,
                    409: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            const actorId = actorIdOrReply(req.session.userId, reply);
            if (typeof actorId !== "string") return actorId;
            try {
                const expense = await ExpenseRepository.generateRecurringDraft(actorId, req.params.id);
                return reply.status(201).send(expense);
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );

    app.get<{ Params: { reportId: ExpenseReportId }; Querystring: ExpenseReportQuery }>(
        "/expense-reports/:reportId",
        {
            preHandler: requirePermission("expenses.read"),
            schema: {
                summary: "Run an expense report",
                description: "Returns a persisted expense summary for approved expenses; budget utilization uses configured monthly budgets and actual approved expenses for the current month.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                params: {
                    type: "object",
                    required: ["reportId"],
                    properties: {
                        reportId: {
                            type: "string",
                            enum: [
                                "monthly-expense",
                                "annual-expense",
                                "category-expense",
                                "branch-expense",
                                "vendor-expense",
                                "paid-outstanding",
                                "budget-utilization",
                            ],
                        },
                    },
                },
                querystring: expenseReportQuerySchema,
                response: {
                    200: expenseReportResponseSchema,
                    400: expenseErrorResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            try {
                return await ExpenseRepository.expenseReport(req.params.reportId, req.query);
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );

    app.post<{ Body: ExpenseInput }>(
        "/expenses",
        {
            preHandler: requirePermission("expenses.create"),
            schema: {
                summary: "Submit an expense for approval",
                description:
                    "Creates a Pending expense with required title, category, date, INR amount, payment method and location. Head Office expenses omit branchId; Branch expenses require an active branch. New expenses cannot be marked as approved or paid by the submitter.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                body: expenseInputSchema,
                response: {
                    201: expenseResponseSchema,
                    400: expenseErrorResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                    503: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            const actorId = actorIdOrReply(req.session.userId, reply);
            if (typeof actorId !== "string") return actorId;
            try {
                const input = normalizeExpenseInput(req.body);
                await validateReceiptForActor(actorId, input);
                const expense = await ExpenseRepository.create(actorId, input);
                return reply.status(201).send(expense);
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );

    app.get<{ Querystring: ExpenseListQuery }>(
        "/expenses",
        {
            preHandler: requirePermission("expenses.read"),
            schema: {
                summary: "List and filter expenses",
                description:
                    "Returns paginated expense records with category, branch, payment-method, date-range, status and text-search filters. Search covers reference, title, vendor, category, branch and submitter.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                querystring: expenseListQuerySchema,
                response: {
                    200: expenseListResponseSchema,
                    400: expenseErrorResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            try {
                return await ExpenseRepository.list(req.query);
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );

    app.get<{ Querystring: ExpenseListQuery }>(
        "/expenses/summary",
        {
            preHandler: requirePermission("expenses.read"),
            schema: {
                summary: "Get filtered expense totals",
                description:
                    "Returns the count and total amount (base amount plus GST) for records matching the supplied expense filters. Values come from persisted records, not frontend demo data.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                querystring: expenseListQuerySchema,
                response: {
                    200: expenseSummaryResponseSchema,
                    400: expenseErrorResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            try {
                return await ExpenseRepository.summary(req.query);
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );

    app.get<{ Params: ExpenseIdParams }>(
        "/expenses/:id",
        {
            preHandler: requirePermission("expenses.read"),
            schema: {
                summary: "Get expense details and workflow history",
                description:
                    "Returns the expense record and its append-only submission, resubmission and approval decision events.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                params: expenseIdParamsSchema,
                response: {
                    200: expenseDetailResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                    404: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            const detail = await ExpenseRepository.findByNumber(req.params.id);
            if (!detail) return reply.status(404).send({ error: "Expense not found." });
            const { workflowEvents, ...expense } = detail;
            return reply.send({ expense, workflowEvents });
        },
    );

    app.get<{ Params: ExpenseIdParams }>(
        "/expenses/:id/payments",
        {
            preHandler: requirePermission("expenses.read"),
            schema: {
                summary: "List recorded payments for an expense",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                params: expenseIdParamsSchema,
                response: {
                    200: expensePaymentListResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                },
            },
        },
        async (req) => ExpenseRepository.listPayments(req.params.id),
    );

    app.post<{ Params: ExpenseIdParams; Body: ExpensePaymentInput }>(
        "/expenses/:id/payments",
        {
            preHandler: requirePermission("expenses.pay"),
            schema: {
                summary: "Record a payment against an approved expense",
                description: "Adds an immutable payment entry and updates the paid balance atomically. Payments cannot exceed the approved outstanding amount.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                params: expenseIdParamsSchema,
                body: expensePaymentInputSchema,
                response: {
                    200: expenseResponseSchema,
                    400: expenseErrorResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                    404: expenseErrorResponseSchema,
                    409: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            const actorId = actorIdOrReply(req.session.userId, reply);
            if (typeof actorId !== "string") return actorId;
            try {
                return await ExpenseRepository.recordPayment(actorId, req.params.id, req.body);
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );

    app.patch<{ Params: ExpenseIdParams; Body: Partial<ExpenseInput> }>(
        "/expenses/:id",
        {
            preHandler: requirePermission("expenses.update"),
            schema: {
                summary: "Correct and resubmit a returned expense",
                description:
                    "Only the original submitter may edit an expense returned for correction. The edit resubmits it as Pending and appends a resubmission event to its audit history.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                params: expenseIdParamsSchema,
                body: expenseUpdateSchema,
                response: {
                    200: expenseResponseSchema,
                    400: expenseErrorResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                    404: expenseErrorResponseSchema,
                    409: expenseErrorResponseSchema,
                    503: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            const actorId = actorIdOrReply(req.session.userId, reply);
            if (typeof actorId !== "string") return actorId;
            try {
                const input = normalizeExpenseInput(req.body);
                await validateReceiptForActor(actorId, input, req.params.id);
                return await ExpenseRepository.updateReturned(actorId, req.params.id, input);
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );

    app.get<{ Params: ExpenseIdParams }>(
        "/expenses/:id/receipt",
        {
            preHandler: requirePermission("expenses.read"),
            schema: {
                summary: "Request an expense receipt download",
                description:
                    "Returns a short-lived signed URL only when the receipt is attached to the requested expense.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                params: expenseIdParamsSchema,
                response: {
                    200: expenseReceiptDownloadResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                    404: expenseErrorResponseSchema,
                    503: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            try {
                const key = await ExpenseRepository.receiptKey(req.params.id);
                if (!key) return reply.status(404).send({ error: "Expense receipt not found." });
                return await createExpenseReceiptDownload(key);
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );

    app.get<{ Querystring: ExpenseApprovalQuery }>(
        "/expense-approvals",
        {
            preHandler: requirePermission("expenses.read"),
            schema: {
                summary: "List expense approval requests",
                description:
                    "Lists approval records with text search across expense, vendor, branch and submitter and an optional workflow status filter.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                querystring: expenseApprovalQuerySchema,
                response: {
                    200: expenseApprovalListResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                },
            },
        },
        async (req) => ExpenseRepository.listApprovals(req.query),
    );

    app.get(
        "/expense-approvals/summary",
        {
            preHandler: requirePermission("expenses.read"),
            schema: {
                summary: "Get expense approval counts",
                description:
                    "Returns persisted counts for Pending, Approved and Returned for correction expense requests.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                response: {
                    200: expenseApprovalSummaryResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                },
            },
        },
        async () => ExpenseRepository.approvalSummary(),
    );

    app.post<{ Params: ExpenseIdParams; Body: ExpenseDecisionInput }>(
        "/expense-approvals/:id/decision",
        {
            preHandler: requirePermission("expenses.approve"),
            schema: {
                summary: "Record an expense approval decision",
                description:
                    "Approves, rejects or returns a Pending expense for correction. Remarks are required, decisions are concurrency-safe and audited, and submitters cannot decide their own expenses.",
                tags: ["Expenses Management"],
                security: [{ sessionCookie: [] }],
                params: expenseIdParamsSchema,
                body: expenseDecisionSchema,
                response: {
                    200: expenseApprovalListResponseSchema.items,
                    400: expenseErrorResponseSchema,
                    401: expenseErrorResponseSchema,
                    403: expenseErrorResponseSchema,
                    404: expenseErrorResponseSchema,
                    409: expenseErrorResponseSchema,
                },
            },
        },
        async (req, reply) => {
            const actorId = actorIdOrReply(req.session.userId, reply);
            if (typeof actorId !== "string") return actorId;
            try {
                return await ExpenseRepository.decide(actorId, req.params.id, req.body);
            } catch (error) {
                return sendExpenseError(error, reply);
            }
        },
    );
}
