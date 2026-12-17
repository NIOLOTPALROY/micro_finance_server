import { afterEach, describe, expect, it, vi } from "vitest";
import { pool } from "../shared/database/pool";
import { PersonalLoanAccountRepository } from "../modules/personal-loan-management/personal-loan-account.repository";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("personal loan collection queries", () => {
  it("returns filtered collection totals independently of the current page", async () => {
    const query = vi.spyOn(pool, "query")
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as never)
      .mockResolvedValueOnce({
        rows: [{ total: "24", scheduled: "24000", paid: "3000", outstanding: "21000" }],
        rowCount: 1,
      } as never);

    const result = await PersonalLoanAccountRepository.findCollectionInstallments({
      fromDate: "2026-12-01",
      toDate: "2026-12-31",
      search: "MEM-001",
      status: "overdue",
      page: 2,
      limit: 10,
    });

    expect(result).toEqual({
      data: [],
      total: 24,
      summary: { scheduled: 24000, paid: 3000, outstanding: 21000 },
    });
    expect(query.mock.calls[0]?.[1]).toEqual(["2026-12-01", "2026-12-31", "overdue", "MEM-001", 10, 10]);
    expect(String(query.mock.calls[0]?.[0])).toContain("CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'");
  });

  it("filters repayment history using inclusive Kolkata calendar dates", async () => {
    const query = vi.spyOn(pool, "query")
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as never)
      .mockResolvedValueOnce({ rows: [{ total: "0", total_amount: "0" }], rowCount: 1 } as never);

    const result = await PersonalLoanAccountRepository.findRepayments({
      fromDate: "2026-12-15",
      toDate: "2026-12-15",
      page: 1,
      limit: 25,
    });

    expect(result).toEqual({ data: [], total: 0, totalAmount: 0 });
    expect(String(query.mock.calls[0]?.[0])).toContain("AT TIME ZONE 'Asia/Kolkata'");
    expect(query.mock.calls[0]?.[1]).toEqual(["2026-12-15", "2026-12-15", 25, 0]);
  });
});
