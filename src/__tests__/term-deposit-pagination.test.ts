import { afterEach, describe, expect, it, vi } from "vitest";
import { pool } from "../shared/database/pool";
import { TermDepositRepository } from "../modules/term-deposit-management/term-deposit.repository";

describe("RD account pagination", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns aggregated metrics and applies filters and pagination in SQL", async () => {
    const query = vi.spyOn(pool, "query").mockResolvedValue({
      rows: [{
        data: [],
        total: "38",
        total_accounts: "35",
        active_count: "20",
        overdue_count: "4",
        matured_count: "7",
        maturing_soon_count: "3",
        annualized_deposits: "180000",
        portfolio_value: "240000",
        branches: ["Central"],
      }],
      rowCount: 1,
    } as never);

    const result = await TermDepositRepository.listAccounts({
      search: "rd-001",
      branch: "Central",
      status: "Open",
      memberId: "00000000-0000-4000-8000-000000000001",
      page: 2,
      limit: 25,
    });

    expect(result).toMatchObject({
      data: [],
      total: 38,
      page: 2,
      limit: 25,
      summary: {
        totalAccounts: 35,
        activeCount: 20,
        overdueCount: 4,
        maturedCount: 7,
        maturingSoonCount: 3,
        annualizedDeposits: 180000,
        portfolioValue: 240000,
        branches: ["Central"],
      },
    });
    const call = query.mock.calls[0];
    expect(call?.[0]).toContain("LIMIT $5 OFFSET $6");
    expect(call?.[0]).toContain("json_agg");
    expect(call?.[1]).toEqual([
      "rd-001",
      "Central",
      "Open",
      "00000000-0000-4000-8000-000000000001",
      25,
      25,
    ]);
  });
});
