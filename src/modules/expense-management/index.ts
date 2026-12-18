import type { FastifyInstance } from "fastify";
import { expenseManagementRoutes } from "./expense.routes";

export async function registerExpenseManagementModule(
  app: FastifyInstance,
): Promise<void> {
  await app.register(expenseManagementRoutes);
}

export { ExpenseManagementError, ExpenseRepository } from "./expense.repository";
export type {
  ExpenseApprovalRecord,
  ExpenseApprovalStatus,
  ExpenseDetail,
  ExpenseInput,
  ExpenseListQuery,
  ExpenseRecord,
} from "./expense.types";
