import { vi } from "vitest";
import { pool } from "../../shared/database/pool";

export function spyOnPoolQueryPreservingSessions(
  mockQuery: (sql: string, values?: unknown[]) => unknown,
) {
  const originalQuery = pool.query.bind(pool);
  return vi.spyOn(pool, "query").mockImplementation(((sql: string, values?: unknown[]) => {
    if (/\b(?:INSERT INTO|UPDATE|DELETE FROM|FROM)\s+session\b/i.test(sql)) {
      return originalQuery(sql, values as never);
    }
    return Promise.resolve(mockQuery(sql, values));
  }) as never);
}
