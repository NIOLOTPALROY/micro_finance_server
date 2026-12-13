import type { FastifyInstance } from "fastify";
import { hrWorkflowRoutes } from "./hr.routes";

export async function registerHrManagementModule(
  app: FastifyInstance,
): Promise<void> {
  await app.register(hrWorkflowRoutes);
}

export { HrRepository } from "./hr.repository";
export { hrWorkflowRoutes } from "./hr.routes";
export type * from "./hr.types";
