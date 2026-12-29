import { afterEach, describe, expect, it, vi } from "vitest";
import { pool } from "../shared/database/pool";
import { ReportsRepository } from "../modules/reports/reports.repository";

function queryResult(rows: unknown[] = []) {
  return {
    rows,
    command: "SELECT",
    rowCount: rows.length,
    oid: 0,
    fields: [],
  } as never;
}

describe("reports repository", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports recorded personal-loan disbursements in profit and loss", async () => {
    const query = vi.spyOn(pool, "query")
      .mockResolvedValueOnce(queryResult([{
        total: "1",
        summary: { totalLoanAmountGiven: "25000.00", operatingExpenses: "1200.00" },
        data: [],
      }]));

    const report = await ReportsRepository.getReport("profit-loss", {});

    expect(report.summary).toMatchObject({
      totalLoanAmountGiven: 25000,
      operatingExpenses: 1200,
    });
    expect(query.mock.calls[0]?.[0]).toContain("SUM(pla.amount)");
    expect(query.mock.calls[0]?.[0]).toContain("SUM(e.amount + e.gst_amount)");
    expect(query).toHaveBeenCalledOnce();
  });

  it("calculates branch collection efficiency from period collections and scheduled dues", async () => {
    const query = vi.spyOn(pool, "query")
      .mockResolvedValueOnce(queryResult([{
        total: "1",
        summary: { totalDisbursed: "0", totalCollected: "0", totalOutstanding: "0" },
        data: [],
      }]));

    await ReportsRepository.getReport("branch-performance", {
      from: "2026-12-01",
      to: "2026-12-31",
    });

    const sql = String(query.mock.calls[0]?.[0]);
    expect(sql).toContain("ROUND(COALESCE(collections.amount, 0) * 100 / due.amount)");
    expect(sql).toContain("installment.due_date BETWEEN");
    expect(sql).toContain("FROM group_loan_accounts");
    expect(sql).toContain("FROM group_loan_repayments");
    expect(sql).toContain("FROM group_loan_installments");
    expect(sql).toContain('AS "activeAccounts"');
    expect(sql).toContain('AS "closedAccounts"');
    expect(sql).not.toContain('0::numeric AS "collectionEfficiency"');
    expect(query).toHaveBeenCalledOnce();
  });

  it("does not bind unused date parameters for an unfiltered disbursement report", async () => {
    const query = vi.spyOn(pool, "query")
      .mockResolvedValueOnce(queryResult([{
        total: "0",
        summary: { totalDisbursed: "0", loanCount: 0, personalCount: 0, groupCount: 0 },
        data: [],
      }]));

    await ReportsRepository.getReport("loan-disbursement", {
      page: 1,
      limit: 10,
      sortOrder: "desc",
    });

    expect(query.mock.calls.map((call) => call[1])).toEqual([[10, 0]]);
  });

  it("starts report filters at the first parameter when the report has no SQL date placeholders", async () => {
    const query = vi.spyOn(pool, "query")
      .mockResolvedValueOnce(queryResult([{
        total: "0",
        summary: { totalDisbursed: "0", loanCount: 0, personalCount: 0, groupCount: 0 },
        data: [],
      }]));

    await ReportsRepository.getReport("loan-disbursement", {
      from: "2026-12-01",
      page: 1,
      limit: 10,
    });

    expect(String(query.mock.calls[0]?.[0])).toContain('r."disbursementDate"::date >= $1::date');
    expect(query.mock.calls.map((call) => call[1])).toEqual([
      ["2026-12-01", 10, 0],
    ]);
  });

  it("includes persisted group-loan accounts in disbursement reports", async () => {
    const query = vi.spyOn(pool, "query").mockResolvedValueOnce(queryResult([{
      total: "2",
      summary: { totalDisbursed: "35000", loanCount: 2, personalCount: 1, groupCount: 1 },
      data: [],
    }]));

    await ReportsRepository.getReport("loan-disbursement", { loanType: "Group" });

    const sql = String(query.mock.calls[0]?.[0]);
    expect(sql).toContain("FROM group_loan_accounts account");
    expect(sql).toContain("'Group'::text AS \"loanType\"");
    expect(sql).toContain("COUNT(*) FILTER (WHERE r.\"loanType\" = 'Group')::int");
  });

  it("reports persisted group principal and interest outstanding splits", async () => {
    const query = vi.spyOn(pool, "query").mockResolvedValueOnce(queryResult([{
      total: "1",
      summary: {
        principalOutstanding: "Not recorded",
        interestOutstanding: "Not recorded",
        totalOutstanding: "4500",
      },
      data: [],
    }]));

    await ReportsRepository.getReport("outstanding-principal-interest", {});

    const sql = String(query.mock.calls[0]?.[0]);
    expect(sql).toContain("FROM group_loan_installments installment");
    expect(sql).toContain("installment.principal_amount - installment.principal_paid");
    expect(sql).toContain("installment.interest_amount - installment.interest_paid");
  });

  it("combines personal and group collections in collection efficiency", async () => {
    const query = vi.spyOn(pool, "query").mockResolvedValueOnce(queryResult([{
      total: "1",
      summary: { amountDue: "10000", amountCollected: "7000", efficiencyPercent: 70 },
      data: [],
    }]));

    await ReportsRepository.getReport("collection-efficiency", {
      from: "2026-12-01",
      to: "2026-12-31",
    });

    const sql = String(query.mock.calls[0]?.[0]);
    expect(sql).toContain("JOIN group_loan_installments installment");
    expect(sql).toContain("JOIN group_loan_repayments repayment");
  });

  it("groups actual receipts by collector across loan types for one Indian calendar day", async () => {
    const client = await pool.connect();
    try {
      await client.query(`
        SET TIME ZONE 'UTC';
        SET search_path = pg_temp;
        CREATE TEMP TABLE branches (id text, name text);
        CREATE TEMP TABLE personal_loan_applications (id int, application_number text, branch_name text);
        CREATE TEMP TABLE personal_loan_accounts (id int, application_id int);
        CREATE TEMP TABLE loan_groups (id int, branch_id text);
        CREATE TEMP TABLE group_loan_applications (id int, group_id int);
        CREATE TEMP TABLE group_loan_accounts (id int, application_id int, account_number text);
        CREATE TEMP TABLE personal_loan_repayments (
          id int, account_id int, received_by text, received_by_name text, amount numeric,
          created_at timestamptz, reference text
        );
        CREATE TEMP TABLE group_loan_repayments (LIKE personal_loan_repayments);
        INSERT INTO branches VALUES ('1','Main'), ('2','East');
        INSERT INTO personal_loan_applications VALUES (1,'PL-1','Main');
        INSERT INTO personal_loan_accounts VALUES (1,1);
        INSERT INTO loan_groups VALUES (1,'2');
        INSERT INTO group_loan_applications VALUES (1,1);
        INSERT INTO group_loan_accounts VALUES (1,1,'GL-1');
        INSERT INTO personal_loan_repayments VALUES
          (1,1,'a','Asha',900,'2026-12-28 18:29:59+00'),
          (2,1,'a','Asha',150.25,'2026-12-28 18:30:00+00'),
          (3,1,'b','Ravi',100,'2026-12-29 18:29:59+00');
        INSERT INTO group_loan_repayments VALUES
          (4,1,'a','Asha',50,'2026-12-29 06:00:00+00'),
          (5,1,'b','Ravi',800,'2026-12-29 18:30:00+00');
      `);
      vi.spyOn(pool, "query").mockImplementation(client.query.bind(client));
      const filters = { from: "2026-12-29", to: "2026-12-29", groupBy: "collector" } as const;
      const report = await ReportsRepository.getReport("collection-efficiency", filters);
      expect(report.summary).toEqual({ amountCollected: 300.25, paymentCount: 3, collectorCount: 2 });
      expect(report.data).toMatchObject([
        { collectorName: "Asha", paymentCount: 2, amountCollected: 200.25, branchName: "East, Main" },
        { collectorName: "Ravi", paymentCount: 1, amountCollected: 100 },
      ]);
      const branch = await ReportsRepository.getReport("collection-efficiency", {
        ...filters, branchId: "1", employeeId: "a",
      });
      expect(branch.summary).toEqual({ amountCollected: 150.25, paymentCount: 1, collectorCount: 1 });
      const empty = await ReportsRepository.getReport("collection-efficiency", {
        ...filters, from: "2026-12-27", to: "2026-12-27",
      });
      expect(empty.summary).toEqual({ amountCollected: 0, paymentCount: 0, collectorCount: 0 });
    } finally {
      client.release(true);
    }
  });
});
