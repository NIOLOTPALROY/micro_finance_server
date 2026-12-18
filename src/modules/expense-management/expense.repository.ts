import type { PoolClient, QueryResultRow } from "pg";
import { randomUUID } from "node:crypto";
import { pool } from "../../shared/database/pool";
import type {
  ExpenseCategory,
  ExpenseCategoryInput,
  ExpenseCategoryUpdate,
  ExpenseApprovalQuery,
  ExpenseApprovalRecord,
  ExpenseApprovalStatus,
  ExpenseDecisionInput,
  ExpenseDetail,
  ExpenseInput,
  ExpenseListQuery,
  ExpensePaymentInput,
  ExpensePaymentRecord,
  ExpenseReportQuery,
  ExpenseReportId,
  ExpenseRecord,
  RecurringExpense,
  RecurringExpenseInput,
  RecurringExpenseStatus,
} from "./expense.types";

interface ExpenseRow extends QueryResultRow {
  id: string;
  expense_number: string;
  title: string;
  category_id: string;
  category_name: string;
  location_type: "Head Office" | "Branch";
  branch_id: string | null;
  branch_name: string | null;
  vendor: string | null;
  expense_date: string;
  amount: string;
  gst_amount: string;
  approved_amount: string;
  paid_amount: string;
  payment_method: ExpenseRecord["paymentMethod"];
  payment_reference: string | null;
  invoice_number: string | null;
  approval_status: ExpenseApprovalStatus;
  created_by_name: string;
  approver_name: string | null;
  approval_date: Date | string | null;
  approval_remarks: string | null;
  description: string | null;
  notes: string | null;
  receipt_file_name: string | null;
  receipt_file_key: string | null;
  submitted_at: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface WorkflowEventRow extends QueryResultRow {
  id: string;
  action: string;
  previous_status: ExpenseApprovalStatus | null;
  new_status: ExpenseApprovalStatus;
  actor_name: string;
  remarks: string | null;
  created_at: Date | string;
}

interface ApprovalRow extends QueryResultRow {
  id: string;
  expense_number: string;
  title: string;
  vendor: string | null;
  total_amount: string;
  category_name: string;
  branch_name: string | null;
  submitted_by: string;
  submitted_at: Date | string;
  approval_status: ExpenseApprovalStatus;
  approver_name: string | null;
  approval_date: Date | string | null;
  approval_remarks: string | null;
  receipt_file_name: string | null;
  event_id: string;
  event_action: string;
}

interface ReceiptUploadRow extends QueryResultRow {
  object_key: string;
  uploaded_by: string;
  content_type: string;
  content_length: string;
  original_file_name: string;
  expense_id: string | null;
}

interface RecurringRow extends QueryResultRow {
  id: string;
  title: string;
  category_id: string;
  category_name: string;
  vendor: string;
  location_type: "Head Office" | "Branch";
  branch_id: string | null;
  branch_name: string | null;
  frequency: RecurringExpense["frequency"];
  amount: string;
  payment_method: ExpenseRecord["paymentMethod"];
  next_due_date: string;
  status: RecurringExpenseStatus;
}

interface FilterSql {
  sql: string;
  values: unknown[];
}

export class ExpenseManagementError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "ExpenseManagementError";
  }
}

function isoDateTime(value: Date | string | null): string | undefined {
  if (value === null) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function recordFromRow(row: ExpenseRow): ExpenseRecord {
  return {
    id: row.expense_number,
    title: row.title,
    categoryId: row.category_id,
    categoryName: row.category_name,
    locationType: row.location_type,
    ...(row.branch_id ? { branchId: row.branch_id } : {}),
    branchName: row.branch_name ?? "Head Office",
    vendor: row.vendor ?? "",
    expenseDate: row.expense_date,
    amount: row.amount,
    gstAmount: row.gst_amount,
    approvedAmount: row.approved_amount,
    paidAmount: row.paid_amount,
    paymentMethod: row.payment_method,
    ...(row.payment_reference ? { paymentReference: row.payment_reference } : {}),
    ...(row.invoice_number ? { invoiceNumber: row.invoice_number } : {}),
    approvalStatus: row.approval_status,
    createdBy: row.created_by_name,
    ...(row.approver_name ? { approverName: row.approver_name } : {}),
    ...(isoDateTime(row.approval_date)
      ? { approvalDate: isoDateTime(row.approval_date) }
      : {}),
    ...(row.approval_remarks ? { approvalRemarks: row.approval_remarks } : {}),
    ...(row.description ? { description: row.description } : {}),
    ...(row.notes ? { notes: row.notes } : {}),
    ...(row.receipt_file_name ? { billFileName: row.receipt_file_name } : {}),
    ...(row.receipt_file_key ? { billFileKey: row.receipt_file_key } : {}),
    submittedAt: isoDateTime(row.submitted_at) ?? "",
    createdAt: isoDateTime(row.created_at) ?? "",
    updatedAt: isoDateTime(row.updated_at) ?? "",
  };
}

const expenseSelect = `
  SELECT e.id, e.expense_number, e.title, e.category_id,
         c.name AS category_name, e.location_type, e.branch_id,
         CASE WHEN e.location_type = 'Head Office' THEN 'Head Office'
              ELSE b.name END AS branch_name,
         e.vendor, e.expense_date::text, e.amount::text, e.gst_amount::text,
         e.approved_amount::text, e.paid_amount::text, e.payment_method,
         e.payment_reference, e.invoice_number, e.approval_status,
         submitter.name AS created_by_name, approver.name AS approver_name,
         e.approval_date, e.approval_remarks, e.description, e.notes,
         e.receipt_file_name, e.receipt_file_key, e.submitted_at,
         e.created_at, e.updated_at
  FROM expenses e
  JOIN expense_categories c ON c.id = e.category_id
  LEFT JOIN branches b ON b.id = e.branch_id
  JOIN users submitter ON submitter.id = e.created_by
  LEFT JOIN users approver ON approver.id = e.approver_id`;

function expenseFilters(query: ExpenseListQuery): FilterSql {
  const predicates: string[] = [];
  const values: unknown[] = [];
  const add = (sql: (parameter: string) => string, value: unknown) => {
    values.push(value);
    predicates.push(sql(`$${values.length}`));
  };
  if (query.search?.trim()) {
    add((parameter) =>
      `(e.expense_number ILIKE ${parameter} OR e.title ILIKE ${parameter} OR COALESCE(e.vendor, '') ILIKE ${parameter} OR c.name ILIKE ${parameter} OR COALESCE(b.name, 'Head Office') ILIKE ${parameter} OR submitter.name ILIKE ${parameter})`,
    `%${query.search.trim()}%`);
  }
  if (query.categoryId) add((parameter) => `e.category_id = ${parameter}`, query.categoryId);
  if (query.branchId) add((parameter) => `e.branch_id = ${parameter}`, query.branchId);
  if (query.paymentMethod) add((parameter) => `e.payment_method = ${parameter}`, query.paymentMethod);
  if (query.from) add((parameter) => `e.expense_date >= ${parameter}::date`, query.from);
  if (query.to) add((parameter) => `e.expense_date <= ${parameter}::date`, query.to);
  const status = query.status ?? query.approvalStatus;
  if (status) add((parameter) => `e.approval_status = ${parameter}`, status);
  if (query.paymentStatus) {
    const paymentStatusPredicates: Record<string, string> = {
      "Needs review": "e.approval_status <> 'Approved'",
      Unpaid: "e.approval_status = 'Approved' AND e.paid_amount = 0",
      "Partially Paid": "e.approval_status = 'Approved' AND e.paid_amount > 0 AND e.paid_amount < e.approved_amount",
      Paid: "e.approval_status = 'Approved' AND e.paid_amount >= e.approved_amount",
    };
    const paymentStatusPredicate = paymentStatusPredicates[query.paymentStatus];
    if (!paymentStatusPredicate) {
      throw new ExpenseManagementError("The payment status filter is invalid.", 400);
    }
    predicates.push(paymentStatusPredicate);
  }
  return { sql: predicates.length ? `WHERE ${predicates.join(" AND ")}` : "", values };
}

function approvalFilters(query: ExpenseApprovalQuery): FilterSql {
  const predicates: string[] = [];
  const values: unknown[] = [];
  if (query.status) {
    values.push(query.status);
    predicates.push(`e.approval_status = $${values.length}`);
  }
  if (query.search?.trim()) {
    values.push(`%${query.search.trim()}%`);
    const parameter = `$${values.length}`;
    predicates.push(
      `(e.expense_number ILIKE ${parameter} OR e.title ILIKE ${parameter} OR COALESCE(e.vendor, '') ILIKE ${parameter} OR COALESCE(b.name, 'Head Office') ILIKE ${parameter} OR submitter.name ILIKE ${parameter})`,
    );
  }
  return { sql: predicates.length ? `WHERE ${predicates.join(" AND ")}` : "", values };
}

async function rollbackAndRethrow(client: PoolClient, error: unknown): Promise<never> {
  try {
    await client.query("ROLLBACK");
  } catch (rollbackError) {
    throw new AggregateError(
      [error, rollbackError],
      "Expense transaction failed and rollback also failed",
    );
  }
  throw error;
}

async function ensureActiveReferences(
  client: PoolClient,
  input: Pick<ExpenseInput, "categoryId" | "locationType" | "branchId">,
): Promise<void> {
  const category = await client.query(
    "SELECT 1 FROM expense_categories WHERE id = $1 AND is_active = TRUE",
    [input.categoryId],
  );
  if (category.rowCount !== 1) {
    throw new ExpenseManagementError("The selected expense category is unavailable.", 400);
  }
  if (input.locationType === "Branch") {
    if (!input.branchId) {
      throw new ExpenseManagementError("A branch is required for branch expenses.", 400);
    }
    const branch = await client.query(
      "SELECT 1 FROM branches WHERE id = $1 AND is_active = TRUE",
      [input.branchId],
    );
    if (branch.rowCount !== 1) {
      throw new ExpenseManagementError("The selected branch is unavailable.", 400);
    }
  } else if (input.branchId) {
    throw new ExpenseManagementError("Head Office expenses cannot specify a branch.", 400);
  }
}

async function findExpenseWithClient(
  client: PoolClient,
  expenseNumber: string,
): Promise<ExpenseRecord | undefined> {
  const result = await client.query<ExpenseRow>(
    `${expenseSelect} WHERE e.expense_number = $1`,
    [expenseNumber],
  );
  const row = result.rows[0];
  return row ? recordFromRow(row) : undefined;
}

export class ExpenseRepository {
  static async listCategories(includeInactive = false): Promise<ExpenseCategory[]> {
    const result = await pool.query<{
      id: string;
      name: string;
      description: string;
      parent_category_id: string | null;
      monthly_budget: string;
      annual_budget: string;
      is_active: boolean;
    }>(
      `SELECT id, name, description, parent_category_id,
              monthly_budget::text, annual_budget::text, is_active
       FROM expense_categories
       WHERE ($1::boolean OR is_active = TRUE)
       ORDER BY name`,
      [includeInactive],
    );
    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      ...(row.parent_category_id ? { parentCategoryId: row.parent_category_id } : {}),
      status: row.is_active ? "Active" : "Inactive",
      monthlyBudget: row.monthly_budget,
      annualBudget: row.annual_budget,
    }));
  }

  static async expenseOptions(): Promise<{
    categories: ExpenseCategory[];
    branches: Array<{ id: string; name: string }>;
  }> {
    const [categories, branches] = await Promise.all([
      this.listCategories(),
      pool.query<{ id: string; name: string }>(
        "SELECT id::text, name FROM branches WHERE is_active = TRUE ORDER BY name",
      ),
    ]);
    return { categories, branches: branches.rows };
  }

  static async createCategory(
    actorId: string,
    input: ExpenseCategoryInput,
  ): Promise<ExpenseCategory> {
    const id = randomUUID();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO expense_categories
           (id, name, description, parent_category_id, monthly_budget, annual_budget)
         VALUES ($1, $2, $3, NULLIF($4, ''), $5::numeric, $6::numeric)`,
        [
          id,
          input.name.trim(),
          input.description.trim(),
          input.parentCategoryId ?? "",
          input.monthlyBudget,
          input.annualBudget,
        ],
      );
      await client.query(
        `INSERT INTO expense_category_events (category_id, actor_id, action, changes)
         VALUES ($1, $2, 'created', $3::jsonb)`,
        [id, actorId, JSON.stringify(input)],
      );
      await client.query("COMMIT");
      const category = (await this.listCategories(true)).find((item) => item.id === id);
      if (!category) throw new Error("Created expense category could not be reloaded.");
      return category;
    } catch (error) {
      return await rollbackAndRethrow(client, error);
    } finally {
      client.release();
    }
  }

  static async updateCategory(
    actorId: string,
    id: string,
    input: ExpenseCategoryUpdate,
  ): Promise<ExpenseCategory | undefined> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE expense_categories
         SET name = COALESCE($2, name),
             description = COALESCE($3, description),
             parent_category_id = CASE WHEN $4::boolean THEN NULLIF($5, '') ELSE parent_category_id END,
             monthly_budget = COALESCE($6::numeric, monthly_budget),
             annual_budget = COALESCE($7::numeric, annual_budget),
             is_active = COALESCE($8, is_active),
             updated_at = NOW()
         WHERE id = $1`,
        [
          id,
          input.name?.trim() || null,
          input.description?.trim() ?? null,
          input.parentCategoryId !== undefined,
          input.parentCategoryId ?? "",
          input.monthlyBudget ?? null,
          input.annualBudget ?? null,
          input.isActive ?? null,
        ],
      );
      if (updated.rowCount !== 1) {
        await client.query("ROLLBACK");
        return undefined;
      }
      await client.query(
        `INSERT INTO expense_category_events (category_id, actor_id, action, changes)
         VALUES ($1, $2, 'updated', $3::jsonb)`,
        [id, actorId, JSON.stringify(input)],
      );
      await client.query("COMMIT");
      return (await this.listCategories(true)).find((item) => item.id === id);
    } catch (error) {
      return await rollbackAndRethrow(client, error);
    } finally {
      client.release();
    }
  }

  static async deactivateCategory(
    actorId: string,
    id: string,
  ): Promise<ExpenseCategory | undefined> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE expense_categories
         SET is_active = FALSE, updated_at = NOW()
         WHERE id = $1 AND is_active = TRUE`,
        [id],
      );
      if (updated.rowCount !== 1) {
        await client.query("ROLLBACK");
        return undefined;
      }
      await client.query(
        `INSERT INTO expense_category_events (category_id, actor_id, action)
         VALUES ($1, $2, 'deactivated')`,
        [id, actorId],
      );
      await client.query("COMMIT");
      return (await this.listCategories(true)).find((item) => item.id === id);
    } catch (error) {
      return await rollbackAndRethrow(client, error);
    } finally {
      client.release();
    }
  }

  static async listRecurring(search?: string): Promise<RecurringExpense[]> {
        const values: unknown[] = [];
        let where = "";
        if (search?.trim()) {
          values.push(`%${search.trim()}%`);
          where = `WHERE (r.title ILIKE $1 OR r.vendor ILIKE $1 OR c.name ILIKE $1 OR COALESCE(b.name, 'Head Office') ILIKE $1)`;
        }
        const result = await pool.query<RecurringRow>(
          `SELECT r.id::text, r.title, r.category_id, c.name AS category_name,
                  r.vendor, r.location_type, r.branch_id::text,
                  CASE WHEN r.location_type = 'Head Office' THEN 'Head Office' ELSE b.name END AS branch_name,
                  r.frequency, r.amount::text, r.payment_method,
                  r.next_due_date::text, r.status
           FROM recurring_expenses r
           JOIN expense_categories c ON c.id = r.category_id
           LEFT JOIN branches b ON b.id = r.branch_id
           ${where}
           ORDER BY r.next_due_date, r.created_at DESC`,
          values,
        );
        return result.rows.map((row) => ({
          id: row.id,
          title: row.title,
          categoryId: row.category_id,
          categoryName: row.category_name,
          vendor: row.vendor,
          locationType: row.location_type,
          ...(row.branch_id ? { branchId: row.branch_id } : {}),
          branchName: row.branch_name ?? "Head Office",
          frequency: row.frequency,
          amount: row.amount,
          paymentMethod: row.payment_method,
          nextDueDate: row.next_due_date,
          status: row.status,
        }));
      }

      static async createRecurring(
        actorId: string,
        input: RecurringExpenseInput,
      ): Promise<RecurringExpense> {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await ensureActiveReferences(client, input);
          const result = await client.query<{ id: string }>(
            `INSERT INTO recurring_expenses (
               title, category_id, vendor, location_type, branch_id, frequency,
               amount, payment_method, next_due_date, created_by
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, $8, $9::date, $10)
             RETURNING id::text`,
            [
              input.title.trim(),
              input.categoryId,
              input.vendor.trim(),
              input.locationType,
              input.branchId ?? null,
              input.frequency,
              input.amount,
              input.paymentMethod,
              input.nextDueDate,
              actorId,
            ],
          );
          const id = result.rows[0]?.id;
          if (!id) throw new Error("Recurring expense was not returned after insert.");
          await client.query("COMMIT");
          const recurring = (await this.listRecurring()).find((item) => item.id === id);
          if (!recurring) throw new Error("Created recurring expense could not be reloaded.");
          return recurring;
        } catch (error) {
          return await rollbackAndRethrow(client, error);
        } finally {
          client.release();
        }
      }

      static async updateRecurringStatus(
        id: string,
        status: RecurringExpenseStatus,
      ): Promise<RecurringExpense | undefined> {
        const result = await pool.query(
          `UPDATE recurring_expenses SET status = $2, updated_at = NOW()
           WHERE id = $1`,
          [id, status],
        );
        if (result.rowCount !== 1) return undefined;
        return (await this.listRecurring()).find((item) => item.id === id);
      }

      static async generateRecurringDraft(
        actorId: string,
        id: string,
      ): Promise<ExpenseRecord> {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const selected = await client.query<{
            id: string;
            title: string;
            category_id: string;
            vendor: string;
            location_type: "Head Office" | "Branch";
            branch_id: string | null;
            frequency: RecurringExpense["frequency"];
            amount: string;
            payment_method: ExpenseRecord["paymentMethod"];
            next_due_date: string;
            status: RecurringExpenseStatus;
          }>(
            `SELECT id::text, title, category_id, vendor, location_type, branch_id::text,
                    frequency, amount::text, payment_method, next_due_date::text, status
             FROM recurring_expenses WHERE id = $1 FOR UPDATE`,
            [id],
          );
          const template = selected.rows[0];
          if (!template) throw new ExpenseManagementError("Recurring expense not found.", 404);
          if (template.status !== "Active") {
            throw new ExpenseManagementError("Paused recurring expenses cannot generate drafts.", 409);
          }
          const due = await client.query<{ due: boolean }>(
            "SELECT $1::date <= CURRENT_DATE AS due",
            [template.next_due_date],
          );
          if (!due.rows[0]?.due) {
            throw new ExpenseManagementError("This recurring expense is not due yet.", 409);
          }
          await ensureActiveReferences(client, {
            categoryId: template.category_id,
            locationType: template.location_type,
            branchId: template.branch_id ?? undefined,
          });
          const inserted = await client.query<{ id: string; expense_number: string }>(
            `INSERT INTO expenses (
               title, category_id, expense_date, amount, payment_method,
               location_type, branch_id, vendor, description, created_by
             )
             VALUES ($1, $2, $3::date, $4::numeric, $5, $6, $7, $8,
                     'Generated from a recurring schedule; review before approval.', $9)
             RETURNING id, expense_number`,
            [
              template.title,
              template.category_id,
              template.next_due_date,
              template.amount,
              template.payment_method,
              template.location_type,
              template.branch_id,
              template.vendor,
              actorId,
            ],
          );
          const created = inserted.rows[0];
          if (!created) throw new Error("Recurring expense draft was not created.");
          await client.query(
            `INSERT INTO expense_workflow_events
               (expense_id, actor_id, action, previous_status, new_status, remarks)
             VALUES ($1, $2, 'submitted', NULL, 'Pending', 'Generated from recurring expense template')`,
            [created.id, actorId],
          );
          await client.query(
            `UPDATE recurring_expenses
             SET next_due_date = CASE frequency
                   WHEN 'Monthly' THEN next_due_date + INTERVAL '1 month'
                   WHEN 'Quarterly' THEN next_due_date + INTERVAL '3 months'
                   WHEN 'Half-yearly' THEN next_due_date + INTERVAL '6 months'
                   WHEN 'Yearly' THEN next_due_date + INTERVAL '1 year'
                 END,
                 updated_at = NOW()
             WHERE id = $1`,
            [id],
          );
          const expense = await findExpenseWithClient(client, created.expense_number);
          if (!expense) throw new Error("Generated expense draft could not be loaded.");
          await client.query("COMMIT");
          return expense;
        } catch (error) {
          return await rollbackAndRethrow(client, error);
        } finally {
          client.release();
        }
      }

      static async recordPayment(
        actorId: string,
        expenseNumber: string,
        input: ExpensePaymentInput,
      ): Promise<ExpenseRecord> {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const selected = await client.query<{
            id: string;
            approval_status: ExpenseApprovalStatus;
            approved_amount: string;
            paid_amount: string;
          }>(
            `SELECT id, approval_status, approved_amount::text, paid_amount::text
             FROM expenses WHERE expense_number = $1 FOR UPDATE`,
            [expenseNumber],
          );
          const expense = selected.rows[0];
          if (!expense) throw new ExpenseManagementError("Expense not found.", 404);
          if (expense.approval_status !== "Approved") {
            throw new ExpenseManagementError("Only approved expenses can be paid.", 409);
          }
          const remainingCents = Math.round((Number(expense.approved_amount) - Number(expense.paid_amount)) * 100);
          const paymentCents = Math.round(Number(input.amount) * 100);
          if (paymentCents <= 0 || paymentCents > remainingCents) {
            throw new ExpenseManagementError(
              "Payment amount must be greater than zero and cannot exceed the approved outstanding amount.",
              400,
            );
          }
          await client.query(
            `INSERT INTO expense_payments
               (expense_id, amount, payment_method, payment_reference, payment_date, recorded_by)
             VALUES ($1, $2::numeric, $3, $4, $5::date, $6)`,
            [
              expense.id,
              input.amount,
              input.paymentMethod,
              input.paymentReference.trim(),
              input.paymentDate,
              actorId,
            ],
          );
          await client.query(
            `UPDATE expenses
             SET paid_amount = paid_amount + $2::numeric,
                 payment_method = $3, payment_reference = $4, updated_at = NOW()
             WHERE id = $1`,
            [expense.id, input.amount, input.paymentMethod, input.paymentReference.trim()],
          );
          const record = await findExpenseWithClient(client, expenseNumber);
          if (!record) throw new Error("Expense payment record could not be loaded.");
          await client.query("COMMIT");
          return record;
        } catch (error) {
          return await rollbackAndRethrow(client, error);
        } finally {
          client.release();
        }
      }

      static async listPayments(expenseNumber: string): Promise<ExpensePaymentRecord[]> {
        const result = await pool.query<{
          id: string;
          amount: string;
          payment_method: ExpenseRecord["paymentMethod"];
          payment_reference: string;
          payment_date: string;
          recorded_by: string;
          created_at: Date | string;
        }>(
          `SELECT payment.id::text, payment.amount::text, payment.payment_method,
                  payment.payment_reference, payment.payment_date::text,
                  actor.name AS recorded_by, payment.created_at
           FROM expense_payments payment
           JOIN expenses e ON e.id = payment.expense_id
           JOIN users actor ON actor.id = payment.recorded_by
           WHERE e.expense_number = $1
           ORDER BY payment.payment_date DESC, payment.created_at DESC, payment.id DESC`,
          [expenseNumber],
        );
        return result.rows.map((row) => ({
          id: row.id,
          amount: row.amount,
          paymentMethod: row.payment_method,
          paymentReference: row.payment_reference,
          paymentDate: row.payment_date,
          recordedBy: row.recorded_by,
          createdAt: isoDateTime(row.created_at) ?? "",
        }));
      }

      static async expenseReport(
        reportId: ExpenseReportId,
        query: ExpenseReportQuery,
      ): Promise<{
        rows: Array<Record<string, string | number>>;
        columns: Array<{ key: string; label: string }>;
        total: number;
      }> {
        if (query.from && query.to && query.from > query.to) {
          throw new ExpenseManagementError("The from date must not be after the to date.", 400);
        }
        const filters = ["e.approval_status = 'Approved'"];
        const values: unknown[] = [];
        const add = (field: string, value: string) => {
          values.push(value);
          filters.push(`${field} = $${values.length}`);
        };
        if (query.from && reportId !== "budget-utilization") {
          values.push(query.from);
          filters.push(`e.expense_date >= $${values.length}::date`);
        }
        if (query.to && reportId !== "budget-utilization") {
          values.push(query.to);
          filters.push(`e.expense_date <= $${values.length}::date`);
        }
        if (query.branchId) add("e.branch_id", query.branchId);
        if (query.categoryId) add("e.category_id", query.categoryId);
        const where = filters.join(" AND ");

        const definitions: Record<ExpenseReportId, {
          sql: string;
          columns: Array<{ key: string; label: string }>;
        }> = {
          "monthly-expense": {
            sql: `SELECT to_char(date_trunc('month', e.expense_date), 'YYYY-MM') AS "month",
                         COUNT(*)::int AS "expenseCount",
                         SUM(e.amount + e.gst_amount)::numeric AS "totalAmount"
                  FROM expenses e WHERE ${where}
                  GROUP BY date_trunc('month', e.expense_date)
                  ORDER BY date_trunc('month', e.expense_date) DESC`,
            columns: [
              { key: "month", label: "Month" },
              { key: "expenseCount", label: "Expenses" },
              { key: "totalAmount", label: "Total expenses" },
            ],
          },
          "annual-expense": {
            sql: `SELECT 'FY ' || CASE WHEN EXTRACT(MONTH FROM e.expense_date) >= 4
                         THEN EXTRACT(YEAR FROM e.expense_date)::int::text || '-' ||
                              RIGHT((EXTRACT(YEAR FROM e.expense_date)::int + 1)::text, 2)
                         ELSE (EXTRACT(YEAR FROM e.expense_date)::int - 1)::text || '-' ||
                              RIGHT(EXTRACT(YEAR FROM e.expense_date)::int::text, 2)
                         END AS "financialYear",
                         COUNT(*)::int AS "expenseCount",
                         SUM(e.amount + e.gst_amount)::numeric AS "totalAmount"
                  FROM expenses e WHERE ${where}
                  GROUP BY "financialYear"
                  ORDER BY "financialYear" DESC`,
            columns: [
              { key: "financialYear", label: "Financial year" },
              { key: "expenseCount", label: "Expenses" },
              { key: "totalAmount", label: "Total expenses" },
            ],
          },
          "category-expense": {
            sql: `SELECT c.id AS "categoryId", c.name AS "categoryName",
                         COUNT(e.id)::int AS "expenseCount",
                         COALESCE(SUM(e.amount + e.gst_amount), 0)::numeric AS "totalAmount"
                  FROM expense_categories c
                  LEFT JOIN expenses e ON e.category_id = c.id AND e.approval_status = 'Approved'
                       ${query.from ? "AND e.expense_date >= $1::date" : ""}
                       ${query.to ? `AND e.expense_date <= $${query.from ? 2 : 1}::date` : ""}
                       ${query.branchId ? `AND e.branch_id = $${values.indexOf(query.branchId) + 1}` : ""}
                  ${query.categoryId ? `WHERE c.id = $${values.indexOf(query.categoryId) + 1}` : ""}
                  GROUP BY c.id, c.name ORDER BY "totalAmount" DESC`,
            columns: [
              { key: "categoryName", label: "Category" },
              { key: "expenseCount", label: "Expenses" },
              { key: "totalAmount", label: "Approved amount" },
            ],
          },
          "branch-expense": {
            sql: `SELECT COALESCE(b.id::text, '') AS "branchId",
                         CASE WHEN e.location_type = 'Head Office' THEN 'Head Office' ELSE b.name END AS "branchName",
                         COUNT(*)::int AS "expenseCount",
                         SUM(e.amount + e.gst_amount)::numeric AS "totalAmount"
                  FROM expenses e LEFT JOIN branches b ON b.id = e.branch_id
                  WHERE ${where}
                  GROUP BY e.location_type, b.id, b.name
                  ORDER BY "totalAmount" DESC`,
            columns: [
              { key: "branchName", label: "Branch / location" },
              { key: "expenseCount", label: "Expenses" },
              { key: "totalAmount", label: "Total expenses" },
            ],
          },
          "vendor-expense": {
            sql: `SELECT COALESCE(NULLIF(e.vendor, ''), 'Unspecified') AS "vendor",
                         COUNT(*)::int AS "expenseCount",
                         SUM(e.amount + e.gst_amount)::numeric AS "totalAmount"
                  FROM expenses e WHERE ${where}
                  GROUP BY COALESCE(NULLIF(e.vendor, ''), 'Unspecified')
                  ORDER BY "totalAmount" DESC`,
            columns: [
              { key: "vendor", label: "Vendor" },
              { key: "expenseCount", label: "Expenses" },
              { key: "totalAmount", label: "Total expenses" },
            ],
          },
          "paid-outstanding": {
            sql: `SELECT e.expense_number AS "expenseId", e.title,
                         COALESCE(NULLIF(e.vendor, ''), 'Unspecified') AS "vendor",
                         e.approved_amount::numeric AS "approvedAmount",
                         e.paid_amount::numeric AS "paidAmount",
                         (e.approved_amount - e.paid_amount)::numeric AS "outstandingAmount"
                  FROM expenses e WHERE ${where}
                  ORDER BY e.expense_date DESC, e.expense_number`,
            columns: [
              { key: "expenseId", label: "Expense ID" },
              { key: "title", label: "Expense" },
              { key: "vendor", label: "Vendor" },
              { key: "approvedAmount", label: "Approved" },
              { key: "paidAmount", label: "Paid" },
              { key: "outstandingAmount", label: "Outstanding" },
            ],
          },
          "budget-utilization": {
            sql: `SELECT c.id AS "categoryId", c.name AS "categoryName",
                         c.monthly_budget::numeric AS "allocatedBudget",
                         COALESCE(SUM(e.amount + e.gst_amount), 0)::numeric AS "actualExpense",
                         GREATEST(c.monthly_budget - COALESCE(SUM(e.amount + e.gst_amount), 0), 0)::numeric AS "remainingBudget",
                         CASE WHEN c.monthly_budget > 0
                              THEN ROUND(COALESCE(SUM(e.amount + e.gst_amount), 0) * 100 / c.monthly_budget)
                              ELSE 0 END::numeric AS "utilizationPercent"
                  FROM expense_categories c
                  LEFT JOIN expenses e ON e.category_id = c.id AND e.approval_status = 'Approved'
                       AND e.expense_date >= date_trunc('month', CURRENT_DATE)::date
                       AND e.expense_date < (date_trunc('month', CURRENT_DATE) + INTERVAL '1 month')::date
                       ${query.branchId ? `AND e.branch_id = $${values.indexOf(query.branchId) + 1}` : ""}
                  ${query.categoryId ? `WHERE c.id = $${values.indexOf(query.categoryId) + 1}` : ""}
                  GROUP BY c.id, c.name, c.monthly_budget
                  ORDER BY "utilizationPercent" DESC`,
            columns: [
              { key: "categoryName", label: "Category" },
              { key: "allocatedBudget", label: "Monthly budget" },
              { key: "actualExpense", label: "Actual this month" },
              { key: "remainingBudget", label: "Remaining" },
              { key: "utilizationPercent", label: "Utilization (%)" },
            ],
          },
        };
        const definition = definitions[reportId];
        const result = await pool.query<QueryResultRow>(definition.sql, values);
        const rows = result.rows.map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([key, value]) => {
              if (typeof value !== "string") return [key, Number(value ?? 0)];
              const number = Number(value);
              return [key, value.trim() !== "" && Number.isFinite(number) ? number : value];
            }),
          ) as Record<string, string | number>,
        );
    return { rows, columns: definition.columns, total: rows.length };
  }

  static async registerReceiptUpload(
    actorId: string,
    upload: {
      key: string;
      contentType: string;
      contentLength: number;
      fileName: string;
    },
  ): Promise<void> {
    await pool.query(
      `INSERT INTO expense_receipt_uploads
         (object_key, uploaded_by, content_type, content_length, original_file_name)
       VALUES ($1, $2, $3, $4, $5)`,
      [upload.key, actorId, upload.contentType, upload.contentLength, upload.fileName],
    );
  }

  static async create(actorId: string, input: ExpenseInput): Promise<ExpenseRecord> {
    if (Boolean(input.billFileKey) !== Boolean(input.billFileName)) {
      throw new ExpenseManagementError(
        "Receipt file key and file name must be provided together.",
        400,
      );
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await ensureActiveReferences(client, input);

      const inserted = await client.query<{ id: string; expense_number: string }>(
        `INSERT INTO expenses (
           title, category_id, expense_date, amount, gst_amount, payment_method,
           payment_reference, invoice_number, location_type, branch_id, vendor,
           receipt_file_key, receipt_file_name, description, notes, created_by
         )
         VALUES (
           $1, $2, $3::date, $4::numeric, COALESCE($5::numeric, 0), $6,
           NULLIF($7, ''), NULLIF($8, ''), $9, $10, NULLIF($11, ''),
           $12, $13, NULLIF($14, ''), NULLIF($15, ''), $16
         )
         RETURNING id, expense_number`,
        [
          input.title.trim(),
          input.categoryId,
          input.expenseDate,
          input.amount,
          input.gstAmount ?? "0",
          input.paymentMethod,
          input.paymentReference ?? "",
          input.invoiceNumber ?? "",
          input.locationType,
          input.branchId ?? null,
          input.vendor ?? "",
          input.billFileKey ?? null,
          input.billFileName ?? null,
          input.description ?? "",
          input.notes ?? "",
          actorId,
        ],
      );
      const created = inserted.rows[0];
      if (!created) throw new Error("Expense insert did not return an ID");

      if (input.billFileKey) {
        const linked = await client.query(
          `UPDATE expense_receipt_uploads
           SET expense_id = $1
           WHERE object_key = $2 AND uploaded_by = $3 AND expense_id IS NULL`,
          [created.id, input.billFileKey, actorId],
        );
        if (linked.rowCount !== 1) {
          throw new ExpenseManagementError(
            "The receipt upload is unavailable or has already been attached.",
            400,
          );
        }
      }

      await client.query(
        `INSERT INTO expense_workflow_events
           (expense_id, actor_id, action, previous_status, new_status)
         VALUES ($1, $2, 'submitted', NULL, 'Pending')`,
        [created.id, actorId],
      );
      const record = await findExpenseWithClient(client, created.expense_number);
      if (!record) throw new Error("Created expense could not be loaded");
      await client.query("COMMIT");
      return record;
    } catch (error) {
      return rollbackAndRethrow(client, error);
    } finally {
      client.release();
    }
  }

  static async list(query: ExpenseListQuery): Promise<{
    data: ExpenseRecord[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    if (query.from && query.to && query.from > query.to) {
      throw new ExpenseManagementError("The from date must not be after the to date.", 400);
    }
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const filters = expenseFilters(query);
    const countResult = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
       LEFT JOIN branches b ON b.id = e.branch_id
       JOIN users submitter ON submitter.id = e.created_by
       ${filters.sql}`,
      filters.values,
    );
    const result = await pool.query<ExpenseRow>(
      `${expenseSelect}
       ${filters.sql}
       ORDER BY e.expense_date DESC, e.created_at DESC
       LIMIT $${filters.values.length + 1}
       OFFSET $${filters.values.length + 2}`,
      [...filters.values, pageSize, (page - 1) * pageSize],
    );
    return {
      data: result.rows.map(recordFromRow),
      total: Number(countResult.rows[0]?.total ?? 0),
      page,
      pageSize,
    };
  }

  static async summary(query: ExpenseListQuery): Promise<{
    count: number;
    totalAmount: string;
  }> {
    if (query.from && query.to && query.from > query.to) {
      throw new ExpenseManagementError("The from date must not be after the to date.", 400);
    }
    const filters = expenseFilters(query);
    const result = await pool.query<{ count: string; total_amount: string }>(
      `SELECT COUNT(*)::text AS count,
              COALESCE(SUM(e.amount + e.gst_amount), 0)::numeric(14, 2)::text AS total_amount
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
       LEFT JOIN branches b ON b.id = e.branch_id
       JOIN users submitter ON submitter.id = e.created_by
       ${filters.sql}`,
      filters.values,
    );
    return {
      count: Number(result.rows[0]?.count ?? 0),
      totalAmount: result.rows[0]?.total_amount ?? "0.00",
    };
  }

  static async findByNumber(expenseNumber: string): Promise<ExpenseDetail | undefined> {
    const record = await pool.query<ExpenseRow>(
      `${expenseSelect} WHERE e.expense_number = $1`,
      [expenseNumber],
    );
    const row = record.rows[0];
    if (!row) return undefined;
    const events = await pool.query<WorkflowEventRow>(
      `SELECT event.id, event.action, event.previous_status, event.new_status,
              actor.name AS actor_name, event.remarks, event.created_at
       FROM expense_workflow_events event
       JOIN users actor ON actor.id = event.actor_id
       WHERE event.expense_id = $1
       ORDER BY event.created_at ASC, event.id ASC`,
      [row.id],
    );
    return {
      ...recordFromRow(row),
      workflowEvents: events.rows.map((event) => ({
        id: event.id,
        action: event.action,
        previousStatus: event.previous_status,
        newStatus: event.new_status,
        actorName: event.actor_name,
        remarks: event.remarks,
        createdAt: isoDateTime(event.created_at) ?? "",
      })),
    };
  }

  static async updateReturned(
    actorId: string,
    expenseNumber: string,
    input: Partial<ExpenseInput>,
  ): Promise<ExpenseRecord> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query<{
        id: string;
        created_by: string;
        approval_status: ExpenseApprovalStatus;
        title: string;
        category_id: string;
        expense_date: string;
        amount: string;
        gst_amount: string;
        payment_method: ExpenseRecord["paymentMethod"];
        payment_reference: string | null;
        invoice_number: string | null;
        location_type: "Head Office" | "Branch";
        branch_id: string | null;
        vendor: string | null;
        description: string | null;
        notes: string | null;
        receipt_file_key: string | null;
        receipt_file_name: string | null;
      }>(
        `SELECT id, created_by, approval_status, title, category_id, expense_date::text,
                amount::text, gst_amount::text, payment_method, payment_reference,
                invoice_number, location_type, branch_id, vendor, description,
                notes, receipt_file_key, receipt_file_name
         FROM expenses
         WHERE expense_number = $1
         FOR UPDATE`,
        [expenseNumber],
      );
      const current = selected.rows[0];
      if (!current || current.created_by !== actorId) {
        throw new ExpenseManagementError("Expense not found.", 404);
      }
      if (current.approval_status !== "Returned for correction") {
        throw new ExpenseManagementError(
          "Only expenses returned for correction can be edited and resubmitted.",
          409,
        );
      }

      const merged: ExpenseInput = {
        title: input.title ?? current.title,
        categoryId: input.categoryId ?? current.category_id,
        expenseDate: input.expenseDate ?? current.expense_date,
        amount: input.amount ?? current.amount,
        gstAmount: input.gstAmount ?? current.gst_amount,
        vendor: input.vendor ?? current.vendor ?? "",
        invoiceNumber: input.invoiceNumber ?? current.invoice_number ?? "",
        locationType: input.locationType ?? current.location_type,
        ...(input.locationType === "Head Office"
          ? {}
          : input.branchId !== undefined
            ? input.branchId ? { branchId: input.branchId } : {}
            : current.branch_id ? { branchId: current.branch_id } : {}),
        paymentMethod: input.paymentMethod ?? current.payment_method,
        paymentReference: input.paymentReference ?? current.payment_reference ?? "",
        description: input.description ?? current.description ?? "",
        notes: input.notes ?? current.notes ?? "",
        ...(input.billFileKey
          ? {
              billFileKey: input.billFileKey,
              billFileName: input.billFileName,
            }
          : current.receipt_file_key
            ? {
                billFileKey: current.receipt_file_key,
                billFileName: current.receipt_file_name ?? undefined,
              }
            : {}),
      };
      await ensureActiveReferences(client, merged);

      let receiptKey = current.receipt_file_key;
      let receiptName = current.receipt_file_name;
      if (input.billFileKey) {
        await client.query(
          "UPDATE expense_receipt_uploads SET expense_id = NULL WHERE expense_id = $1",
          [current.id],
        );
        const linked = await client.query(
          `UPDATE expense_receipt_uploads
           SET expense_id = $1
           WHERE object_key = $2 AND uploaded_by = $3
             AND (expense_id IS NULL OR expense_id = $1)`,
          [current.id, input.billFileKey, actorId],
        );
        if (linked.rowCount !== 1) {
          throw new ExpenseManagementError(
            "The receipt upload is unavailable or has already been attached.",
            400,
          );
        }
        receiptKey = input.billFileKey;
        receiptName = input.billFileName ?? null;
      }

      await client.query(
        `UPDATE expenses
         SET title = $2, category_id = $3, expense_date = $4::date,
             amount = $5::numeric, gst_amount = $6::numeric,
             payment_method = $7, payment_reference = NULLIF($8, ''),
             invoice_number = NULLIF($9, ''), location_type = $10,
             branch_id = $11, vendor = NULLIF($12, ''),
             receipt_file_key = $13, receipt_file_name = $14,
             description = NULLIF($15, ''), notes = NULLIF($16, ''),
             approval_status = 'Pending', approved_amount = 0,
             approver_id = NULL, approval_date = NULL, approval_remarks = NULL,
             submitted_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [
          current.id,
          merged.title.trim(),
          merged.categoryId,
          merged.expenseDate,
          merged.amount,
          merged.gstAmount ?? "0",
          merged.paymentMethod,
          merged.paymentReference ?? "",
          merged.invoiceNumber ?? "",
          merged.locationType,
          merged.branchId ?? null,
          merged.vendor ?? "",
          receiptKey,
          receiptName,
          merged.description ?? "",
          merged.notes ?? "",
        ],
      );
      await client.query(
        `INSERT INTO expense_workflow_events
           (expense_id, actor_id, action, previous_status, new_status)
         VALUES ($1, $2, 'resubmitted', 'Returned for correction', 'Pending')`,
        [current.id, actorId],
      );
      const record = await findExpenseWithClient(client, expenseNumber);
      if (!record) throw new Error("Updated expense could not be loaded");
      await client.query("COMMIT");
      return record;
    } catch (error) {
      return rollbackAndRethrow(client, error);
    } finally {
      client.release();
    }
  }

  static async availableReceipt(
    actorId: string,
    key: string,
    expenseNumber?: string,
  ): Promise<ReceiptUploadRow | undefined> {
    const values: string[] = [key, actorId];
    const linkedToExpense = expenseNumber
      ? (() => {
          values.push(expenseNumber);
          return "OR expense_id = (SELECT id FROM expenses WHERE expense_number = $3 AND created_by = $2)";
        })()
      : "";
    const result = await pool.query<ReceiptUploadRow>(
      `SELECT object_key, uploaded_by, content_type, content_length::text,
              original_file_name, expense_id
       FROM expense_receipt_uploads
       WHERE object_key = $1 AND uploaded_by = $2
         AND (expense_id IS NULL ${linkedToExpense})`,
      values,
    );
    return result.rows[0];
  }

  static async receiptKey(expenseNumber: string): Promise<string | undefined> {
    const result = await pool.query<{ receipt_file_key: string | null }>(
      "SELECT receipt_file_key FROM expenses WHERE expense_number = $1",
      [expenseNumber],
    );
    return result.rows[0]?.receipt_file_key ?? undefined;
  }

  static async listApprovals(
    query: ExpenseApprovalQuery,
  ): Promise<ExpenseApprovalRecord[]> {
    const filters = approvalFilters(query);
    const result = await pool.query<ApprovalRow>(
      `SELECT latest.id, e.expense_number, e.title, e.vendor,
              (e.amount + e.gst_amount)::numeric(14, 2)::text AS total_amount,
              c.name AS category_name,
              CASE WHEN e.location_type = 'Head Office' THEN 'Head Office'
                   ELSE b.name END AS branch_name,
              submitter.name AS submitted_by, e.submitted_at,
              e.approval_status, approver.name AS approver_name,
              e.approval_date, e.approval_remarks, e.receipt_file_name,
              latest.id AS event_id, latest.action AS event_action
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
       LEFT JOIN branches b ON b.id = e.branch_id
       JOIN users submitter ON submitter.id = e.created_by
       LEFT JOIN users approver ON approver.id = e.approver_id
       LEFT JOIN LATERAL (
         SELECT event.id, event.action
         FROM expense_workflow_events event
         WHERE event.expense_id = e.id
         ORDER BY event.created_at DESC, event.id DESC
         LIMIT 1
       ) latest ON TRUE
       ${filters.sql}
       ORDER BY
         CASE WHEN e.approval_status = 'Pending' THEN 0 ELSE 1 END,
         e.submitted_at DESC`,
      filters.values,
    );
    return result.rows.map((row) => ({
      id: row.event_id,
      expenseId: row.expense_number,
      expenseTitle: row.title,
      vendor: row.vendor ?? "",
      amount: row.total_amount,
      categoryName: row.category_name,
      branchName: row.branch_name ?? "Head Office",
      submittedBy: row.submitted_by,
      submittedAt: isoDateTime(row.submitted_at) ?? "",
      approvalStatus: row.approval_status,
      ...(row.approver_name ? { approverName: row.approver_name } : {}),
      ...(isoDateTime(row.approval_date)
        ? { approvalDate: isoDateTime(row.approval_date) }
        : {}),
      ...(row.approval_remarks ? { remarks: row.approval_remarks } : {}),
      ...(row.event_action === "rejected" && row.approval_remarks
        ? { rejectionReason: row.approval_remarks }
        : {}),
      ...(row.receipt_file_name ? { receiptFileName: row.receipt_file_name } : {}),
    }));
  }

  static async approvalSummary(): Promise<{
    pending: number;
    approved: number;
    returnedForCorrection: number;
  }> {
    const result = await pool.query<{
      pending: string;
      approved: string;
      returned_for_correction: string;
    }>(
      `SELECT COUNT(*) FILTER (WHERE approval_status = 'Pending')::text AS pending,
              COUNT(*) FILTER (WHERE approval_status = 'Approved')::text AS approved,
              COUNT(*) FILTER (
                WHERE approval_status = 'Returned for correction'
              )::text AS returned_for_correction
       FROM expenses`,
    );
    const row = result.rows[0];
    return {
      pending: Number(row?.pending ?? 0),
      approved: Number(row?.approved ?? 0),
      returnedForCorrection: Number(row?.returned_for_correction ?? 0),
    };
  }

  static async decide(
    actorId: string,
    expenseNumber: string,
    input: ExpenseDecisionInput,
  ): Promise<ExpenseApprovalRecord> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query<{
        id: string;
        created_by: string;
        approval_status: ExpenseApprovalStatus;
      }>(
        `SELECT id, created_by, approval_status
         FROM expenses
         WHERE expense_number = $1
         FOR UPDATE`,
        [expenseNumber],
      );
      const current = selected.rows[0];
      if (!current) throw new ExpenseManagementError("Expense not found.", 404);
      if (current.created_by === actorId) {
        throw new ExpenseManagementError(
          "An expense submitter cannot approve or return their own expense.",
          403,
        );
      }
      if (current.approval_status !== "Pending") {
        throw new ExpenseManagementError(
          "Only pending expenses can receive an approval decision.",
          409,
        );
      }

      const action = input.decision === "Returned for correction"
        ? "returned_for_correction"
        : input.decision.toLowerCase();
      const approvedAmount = input.decision === "Approved"
        ? "(amount + gst_amount)"
        : "0";
      await client.query(
        `UPDATE expenses
         SET approval_status = $2, approved_amount = ${approvedAmount},
             approver_id = $3, approval_date = NOW(),
             approval_remarks = $4, updated_at = NOW()
         WHERE id = $1`,
        [current.id, input.decision, actorId, input.remarks.trim()],
      );
      await client.query(
        `INSERT INTO expense_workflow_events
           (expense_id, actor_id, action, previous_status, new_status, remarks)
         VALUES ($1, $2, $3, 'Pending', $4, $5)`,
        [current.id, actorId, action, input.decision, input.remarks.trim()],
      );
      const result = await client.query<ApprovalRow>(
        `SELECT event.id, e.expense_number, e.title, e.vendor,
                (e.amount + e.gst_amount)::numeric(14, 2)::text AS total_amount,
                c.name AS category_name,
                CASE WHEN e.location_type = 'Head Office' THEN 'Head Office'
                     ELSE b.name END AS branch_name,
                submitter.name AS submitted_by, e.submitted_at,
                e.approval_status, approver.name AS approver_name,
                e.approval_date, e.approval_remarks, e.receipt_file_name,
                event.id AS event_id, event.action AS event_action
         FROM expenses e
         JOIN expense_categories c ON c.id = e.category_id
         LEFT JOIN branches b ON b.id = e.branch_id
         JOIN users submitter ON submitter.id = e.created_by
         LEFT JOIN users approver ON approver.id = e.approver_id
         JOIN expense_workflow_events event
           ON event.expense_id = e.id AND event.actor_id = $2
          AND event.action = $3
         WHERE e.id = $1
         ORDER BY event.created_at DESC
         LIMIT 1`,
        [current.id, actorId, action],
      );
      const row = result.rows[0];
      if (!row) throw new Error("Expense decision could not be loaded");
      await client.query("COMMIT");
      return {
        id: row.event_id,
        expenseId: row.expense_number,
        expenseTitle: row.title,
        vendor: row.vendor ?? "",
        amount: row.total_amount,
        categoryName: row.category_name,
        branchName: row.branch_name ?? "Head Office",
        submittedBy: row.submitted_by,
        submittedAt: isoDateTime(row.submitted_at) ?? "",
        approvalStatus: row.approval_status,
        ...(row.approver_name ? { approverName: row.approver_name } : {}),
        ...(isoDateTime(row.approval_date)
          ? { approvalDate: isoDateTime(row.approval_date) }
          : {}),
        ...(row.approval_remarks ? { remarks: row.approval_remarks } : {}),
        ...(row.event_action === "rejected" && row.approval_remarks
          ? { rejectionReason: row.approval_remarks }
          : {}),
        ...(row.receipt_file_name ? { receiptFileName: row.receipt_file_name } : {}),
      };
    } catch (error) {
      return rollbackAndRethrow(client, error);
    } finally {
      client.release();
    }
  }
}
