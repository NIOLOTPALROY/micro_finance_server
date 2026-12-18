import type { FastifyInstance } from "fastify";
import { companyManagementRoutes } from "./company.routes";

export async function registerCompanyManagementModule(
  app: FastifyInstance,
): Promise<void> {
  await app.register(companyManagementRoutes);
}
