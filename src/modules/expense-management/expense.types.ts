export const EXPENSE_APPROVAL_STATUSES = [
  "Pending",
  "Approved",
  "Rejected",
  "Returned for correction",
] as const;

export type ExpenseApprovalStatus = (typeof EXPENSE_APPROVAL_STATUSES)[number];
export type ExpenseLocationType = "Head Office" | "Branch";
export type ExpensePaymentMethod =
  | "Bank transfer"
  | "Cheque"
  | "Cash"
  | "UPI"
  | "Card";
export type ExpensePaymentStatus =
  | "Unpaid"
  | "Partially Paid"
  | "Paid"
  | "Needs review";
export type ExpenseFrequency = "Monthly" | "Quarterly" | "Half-yearly" | "Yearly";
export type RecurringExpenseStatus = "Active" | "Paused";
export type ExpenseReportId =
  | "monthly-expense"
  | "annual-expense"
  | "category-expense"
  | "branch-expense"
  | "vendor-expense"
  | "paid-outstanding"
  | "budget-utilization";

export interface ExpenseCategoryInput {
  id?: string;
  name: string;
  description: string;
  parentCategoryId?: string;
  monthlyBudget: string;
  annualBudget: string;
}

export interface ExpenseCategoryUpdate extends Partial<ExpenseCategoryInput> {
  isActive?: boolean;
}

export interface ExpenseCategory {
  id: string;
  name: string;
  description: string;
  parentCategoryId?: string;
  status: "Active" | "Inactive";
  monthlyBudget: string;
  annualBudget: string;
}

export interface RecurringExpenseInput {
  title: string;
  categoryId: string;
  vendor: string;
  locationType: ExpenseLocationType;
  branchId?: string;
  frequency: ExpenseFrequency;
  amount: string;
  paymentMethod: ExpensePaymentMethod;
  nextDueDate: string;
}

export interface RecurringExpense extends RecurringExpenseInput {
  id: string;
  categoryName: string;
  branchName: string;
  status: RecurringExpenseStatus;
}

export interface ExpensePaymentInput {
  amount: string;
  paymentMethod: ExpensePaymentMethod;
  paymentReference: string;
  paymentDate: string;
}

export interface ExpensePaymentRecord extends ExpensePaymentInput {
  id: string;
  recordedBy: string;
  createdAt: string;
}

export interface ExpenseInput {
  title: string;
  categoryId: string;
  expenseDate: string;
  amount: string;
  gstAmount?: string;
  paidAmount?: string;
  vendor?: string;
  invoiceNumber?: string;
  locationType: ExpenseLocationType;
  branchId?: string;
  paymentMethod: ExpensePaymentMethod;
  paymentReference?: string;
  description?: string;
  notes?: string;
  billFileKey?: string;
  billFileName?: string;
}

export interface ExpenseListQuery {
  search?: string;
  categoryId?: string;
  branchId?: string;
  paymentMethod?: ExpensePaymentMethod;
  from?: string;
  to?: string;
  status?: ExpenseApprovalStatus;
  approvalStatus?: ExpenseApprovalStatus;
  paymentStatus?: ExpensePaymentStatus;
  page?: number;
  pageSize?: number;
}

export interface ExpenseRecord {
  id: string;
  title: string;
  categoryId: string;
  categoryName: string;
  locationType: ExpenseLocationType;
  branchId?: string;
  branchName: string;
  vendor: string;
  expenseDate: string;
  amount: string;
  gstAmount: string;
  approvedAmount: string;
  paidAmount: string;
  paymentMethod: ExpensePaymentMethod;
  paymentReference?: string;
  invoiceNumber?: string;
  approvalStatus: ExpenseApprovalStatus;
  createdBy: string;
  approverName?: string;
  approvalDate?: string;
  approvalRemarks?: string;
  description?: string;
  notes?: string;
  billFileName?: string;
  billFileKey?: string;
  submittedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseWorkflowEvent {
  id: string;
  action: string;
  previousStatus: ExpenseApprovalStatus | null;
  newStatus: ExpenseApprovalStatus;
  actorName: string;
  remarks: string | null;
  createdAt: string;
}

export interface ExpenseDetail extends ExpenseRecord {
  workflowEvents: ExpenseWorkflowEvent[];
}

export interface ExpenseApprovalRecord {
  id: string;
  expenseId: string;
  expenseTitle: string;
  vendor: string;
  amount: string;
  categoryName: string;
  branchName: string;
  submittedBy: string;
  submittedAt: string;
  approvalStatus: ExpenseApprovalStatus;
  approverName?: string;
  approvalDate?: string;
  remarks?: string;
  rejectionReason?: string;
  receiptFileName?: string;
}

export interface ExpenseApprovalQuery {
  search?: string;
  status?: ExpenseApprovalStatus;
}

export interface ExpenseDecisionInput {
  decision: Exclude<ExpenseApprovalStatus, "Pending">;
  remarks: string;
}

export interface ExpenseReceiptUploadInput {
  content_type: string;
  content_length: number;
  file_name: string;
}

export interface ExpenseReportQuery {
  from?: string;
  to?: string;
  branchId?: string;
  categoryId?: string;
}
