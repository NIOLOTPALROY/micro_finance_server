import type { FastifyInstance } from "fastify";
import { reportsRoutes } from "./reports.routes";

export async function registerReportsModule(app: FastifyInstance): Promise<void> {
  await app.register(reportsRoutes);
}
