import type { FastifyInstance } from "fastify";
import { personalLoanRoutes } from "./personal-loan.routes";

export async function registerPersonalLoanManagementModule(
  app: FastifyInstance,
): Promise<void> {
  await app.register(personalLoanRoutes);
}

export { personalLoanRoutes } from "./personal-loan.routes";
export { PersonalLoanRepository } from "./personal-loan.repository";
export { calculatePersonalLoan } from "./personal-loan-calculations";
export type {
  CreatePersonalLoanApplicationInput,
  PersonalLoanApplication,
  PersonalLoanApplicationStatus,
  PersonalLoanDocument,
  PersonalLoanMemberSnapshot,
  UpdatePersonalLoanApplicationInput,
} from "./personal-loan.types";
