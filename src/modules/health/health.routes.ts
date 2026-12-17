import type { FastifyInstance } from "fastify";
import { pool } from "../../shared/database/pool";

export async function healthRoutes(app: FastifyInstance): Promise<void> {
    app.get("/health", async () => {
        let databaseStatus = "ok";

        try {
            await pool.query("SELECT 1");
        } catch (error) {
            databaseStatus = "error";
            app.log.error(error, "Health check database error");
        }

        return {
            server: "ok",
            revision: process.env.APP_COMMIT ?? "unknown",
            timestamp: new Date().toISOString(),
            database: databaseStatus,
        };
    });
}
