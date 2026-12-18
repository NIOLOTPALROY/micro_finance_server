import { EXPENSE_APPROVAL_STATUSES } from "./expense.types";

const errorSchema = {
  type: "object",
  required: ["error"],
  properties: { error: { type: "string" } },
} as const;

const expenseInputProperties = {
  title: { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" },
  categoryId: { type: "string", minLength: 1, maxLength: 64 },
  expenseDate: { type: "string", format: "date" },
  amount: {
    type: "string",
    pattern: "^(?=.*[1-9])(?:0|[1-9]\\d{0,11})(?:\\.\\d{1,2})?$",
    description: "Positive amount in INR, up to two decimal places.",
  },
  gstAmount: {
    type: "string",
    pattern: "^(0|[1-9]\\d{0,11})(\\.\\d{1,2})?$",
    default: "0",
  },
  paidAmount: {
    type: "string",
    enum: ["0", "0.0", "0.00"],
    description: "Expense submission does not record payments; only zero is accepted.",
  },
  vendor: { type: "string", maxLength: 200 },
  invoiceNumber: { type: "string", maxLength: 120 },
  locationType: { type: "string", enum: ["Head Office", "Branch"] },
  branchId: {
    anyOf: [
      { type: "string", format: "uuid" },
      { type: "string", const: "" },
    ],
  },
  paymentMethod: {
    type: "string",
    enum: ["Bank transfer", "Cheque", "Cash", "UPI", "Card"],
  },
  paymentReference: { type: "string", maxLength: 120 },
  description: { type: "string", maxLength: 5000 },
  notes: { type: "string", maxLength: 5000 },
  billFileKey: { type: "string", maxLength: 512 },
  billFileName: { type: "string", maxLength: 255 },
} as const;

export const expenseInputSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "title",
    "categoryId",
    "expenseDate",
    "amount",
    "locationType",
    "paymentMethod",
  ],
  properties: expenseInputProperties,
} as const;

export const expenseUpdateSchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: expenseInputProperties,
} as const;

export const expenseListQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    search: { type: "string", maxLength: 120 },
    categoryId: { type: "string", maxLength: 64 },
    branchId: { type: "string", format: "uuid" },
    paymentMethod: {
      type: "string",
      enum: ["Bank transfer", "Cheque", "Cash", "UPI", "Card"],
    },
    from: { type: "string", format: "date" },
    to: { type: "string", format: "date" },
    status: { type: "string", enum: EXPENSE_APPROVAL_STATUSES },
    approvalStatus: { type: "string", enum: EXPENSE_APPROVAL_STATUSES },
    paymentStatus: {
      type: "string",
      enum: ["Unpaid", "Partially Paid", "Paid", "Needs review"],
    },
    page: { type: "integer", minimum: 1, default: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  },
} as const;

export const expenseApprovalQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    search: { type: "string", maxLength: 120 },
    status: { type: "string", enum: EXPENSE_APPROVAL_STATUSES },
  },
} as const;

export const expenseDecisionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["decision", "remarks"],
  properties: {
    decision: {
      type: "string",
      enum: ["Approved", "Rejected", "Returned for correction"],
    },
    remarks: { type: "string", minLength: 1, maxLength: 2000, pattern: "\\S" },
  },
} as const;

export const expenseIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 32 } },
} as const;

export const expenseResponseSchema = {
  type: "object",
  required: [
    "id",
    "title",
    "categoryId",
    "categoryName",
    "locationType",
    "branchName",
    "vendor",
    "expenseDate",
    "amount",
    "gstAmount",
    "approvedAmount",
    "paidAmount",
    "paymentMethod",
    "approvalStatus",
    "createdBy",
    "submittedAt",
    "createdAt",
    "updatedAt",
  ],
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    categoryId: { type: "string" },
    categoryName: { type: "string" },
    locationType: { type: "string", enum: ["Head Office", "Branch"] },
    branchId: { type: "string", format: "uuid" },
    branchName: { type: "string" },
    vendor: { type: "string" },
    expenseDate: { type: "string", format: "date" },
    amount: { type: "string" },
    gstAmount: { type: "string" },
    approvedAmount: { type: "string" },
    paidAmount: { type: "string" },
    paymentMethod: { type: "string" },
    paymentReference: { type: "string" },
    invoiceNumber: { type: "string" },
    approvalStatus: { type: "string", enum: EXPENSE_APPROVAL_STATUSES },
    createdBy: { type: "string" },
    approverName: { type: "string" },
    approvalDate: { type: "string", format: "date-time" },
    approvalRemarks: { type: "string" },
    description: { type: "string" },
    notes: { type: "string" },
    billFileName: { type: "string" },
    billFileKey: { type: "string" },
    submittedAt: { type: "string", format: "date-time" },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

export const expenseDetailResponseSchema = {
  type: "object",
  required: ["expense", "workflowEvents"],
  properties: {
    expense: expenseResponseSchema,
    workflowEvents: {
      type: "array",
      items: {
        type: "object",
        required: [
          "id",
          "action",
          "previousStatus",
          "newStatus",
          "actorName",
          "remarks",
          "createdAt",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          action: { type: "string" },
          previousStatus: { type: ["string", "null"], enum: [...EXPENSE_APPROVAL_STATUSES, null] },
          newStatus: { type: "string", enum: EXPENSE_APPROVAL_STATUSES },
          actorName: { type: "string" },
          remarks: { type: ["string", "null"] },
          createdAt: { type: "string", format: "date-time" },
        },
      },
    },
  },
} as const;

export const expenseListResponseSchema = {
  type: "object",
  required: ["data", "total", "page", "pageSize"],
  properties: {
    data: { type: "array", items: expenseResponseSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const expenseCategoryListResponseSchema = {
  type: "array",
  items: {
    type: "object",
    required: ["id", "name", "description", "status", "monthlyBudget", "annualBudget"],
    properties: {
      id: { type: "string" },
      name: { type: "string" },
      description: { type: "string" },
      parentCategoryId: { type: "string" },
      status: { type: "string", enum: ["Active", "Inactive"] },
      monthlyBudget: { type: "string" },
      annualBudget: { type: "string" },
    },
  },
} as const;

const budgetAmount = {
  type: "string",
  pattern: "^(0|[1-9]\\d{0,11})(\\.\\d{1,2})?$",
} as const;

export const expenseCategoryInputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "description", "monthlyBudget", "annualBudget"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" },
    description: { type: "string", maxLength: 2000 },
    parentCategoryId: { type: "string", maxLength: 64 },
    monthlyBudget: budgetAmount,
    annualBudget: budgetAmount,
  },
} as const;

export const expenseCategoryUpdateSchema = {
  ...expenseCategoryInputSchema,
  required: [],
  minProperties: 1,
  properties: {
    ...expenseCategoryInputSchema.properties,
    isActive: { type: "boolean" },
  },
} as const;

export const expenseCategoryIdParamsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

export const expenseRecurringInputSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "title",
    "categoryId",
    "vendor",
    "locationType",
    "frequency",
    "amount",
    "paymentMethod",
    "nextDueDate",
  ],
  properties: {
    title: { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" },
    categoryId: { type: "string", minLength: 1, maxLength: 64 },
    vendor: { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" },
    locationType: { type: "string", enum: ["Head Office", "Branch"] },
    branchId: { type: "string", format: "uuid" },
    frequency: { type: "string", enum: ["Monthly", "Quarterly", "Half-yearly", "Yearly"] },
    amount: expenseInputProperties.amount,
    paymentMethod: expenseInputProperties.paymentMethod,
    nextDueDate: { type: "string", format: "date" },
  },
} as const;

export const expenseRecurringStatusSchema = {
  type: "object",
  additionalProperties: false,
  required: ["status"],
  properties: { status: { type: "string", enum: ["Active", "Paused"] } },
} as const;

export const expensePaymentInputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["amount", "paymentMethod", "paymentReference", "paymentDate"],
  properties: {
    amount: expenseInputProperties.amount,
    paymentMethod: expenseInputProperties.paymentMethod,
    paymentReference: { type: "string", minLength: 1, maxLength: 120, pattern: "\\S" },
    paymentDate: { type: "string", format: "date" },
  },
} as const;

export const expensePaymentListResponseSchema = {
  type: "array",
  items: {
    type: "object",
    required: ["id", "amount", "paymentMethod", "paymentReference", "paymentDate", "recordedBy", "createdAt"],
    properties: {
      id: { type: "string", format: "uuid" },
      amount: { type: "string" },
      paymentMethod: { type: "string", enum: ["Bank transfer", "Cheque", "Cash", "UPI", "Card"] },
      paymentReference: { type: "string" },
      paymentDate: { type: "string", format: "date" },
      recordedBy: { type: "string" },
      createdAt: { type: "string", format: "date-time" },
    },
  },
} as const;

export const expenseReportQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    from: { type: "string", format: "date" },
    to: { type: "string", format: "date" },
    branchId: { type: "string", format: "uuid" },
    categoryId: { type: "string", maxLength: 64 },
  },
} as const;

export const expenseReportResponseSchema = {
  type: "object",
  required: ["rows", "columns", "total"],
  properties: {
    rows: {
      type: "array",
      items: { type: "object", additionalProperties: { type: ["string", "number"] } },
    },
    columns: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "label"],
        properties: { key: { type: "string" }, label: { type: "string" } },
      },
    },
    total: { type: "integer" },
  },
} as const;

export const expenseApprovalListResponseSchema = {
  type: "array",
  items: {
    type: "object",
    required: [
      "id",
      "expenseId",
      "expenseTitle",
      "vendor",
      "amount",
      "categoryName",
      "branchName",
      "submittedBy",
      "submittedAt",
      "approvalStatus",
    ],
    properties: {
      id: { type: "string", format: "uuid" },
      expenseId: { type: "string" },
      expenseTitle: { type: "string" },
      vendor: { type: "string" },
      amount: { type: "string" },
      categoryName: { type: "string" },
      branchName: { type: "string" },
      submittedBy: { type: "string" },
      submittedAt: { type: "string", format: "date-time" },
      approvalStatus: { type: "string", enum: EXPENSE_APPROVAL_STATUSES },
      approverName: { type: "string" },
      approvalDate: { type: "string", format: "date-time" },
      remarks: { type: "string" },
      rejectionReason: { type: "string" },
      receiptFileName: { type: "string" },
    },
  },
} as const;

export const expenseSummaryResponseSchema = {
  type: "object",
  required: ["count", "totalAmount"],
  properties: {
    count: { type: "integer" },
    totalAmount: { type: "string" },
  },
} as const;

export const expenseReceiptUploadBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["content_type", "content_length", "file_name"],
  properties: {
    content_type: {
      type: "string",
      enum: ["application/pdf", "image/jpeg", "image/png"],
    },
    content_length: { type: "integer", minimum: 1 },
    file_name: { type: "string", minLength: 1, maxLength: 255, pattern: "\\S" },
  },
} as const;

export const expenseReceiptUploadResponseSchema = {
  type: "object",
  required: ["method", "file_field", "key", "url", "fields", "expires_in"],
  properties: {
    method: { type: "string", const: "POST" },
    file_field: { type: "string", const: "file" },
    key: { type: "string" },
    url: { type: "string", format: "uri" },
    fields: { type: "object", additionalProperties: { type: "string" } },
    expires_in: { type: "integer" },
  },
} as const;

export const expenseReceiptDownloadResponseSchema = {
  type: "object",
  required: ["url", "expires_in"],
  properties: {
    url: { type: "string", format: "uri" },
    expires_in: { type: "integer" },
  },
} as const;

export const expenseApprovalSummaryResponseSchema = {
  type: "object",
  required: ["pending", "approved", "returnedForCorrection"],
  properties: {
    pending: { type: "integer" },
    approved: { type: "integer" },
    returnedForCorrection: { type: "integer" },
  },
} as const;

export const expenseErrorResponseSchema = errorSchema;
