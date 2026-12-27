import { afterEach, describe, expect, it, vi } from "vitest";
import { pool } from "../shared/database/pool";
import { TermDepositRepository, type RDCreateInput } from "../modules/term-deposit-management/term-deposit.repository";

const input: RDCreateInput = {
  memberId: "member-1",
  nomineeName: "Test Nominee",
  nomineeRelationship: "Parent",
  nomineeDateOfBirth: "1980-01-01",
  nomineeProof: "PAN",
  productName: "Monthly RD",
  installmentAmount: 1000,
  frequency: "Monthly",
  annualRate: 6,
  tenurePeriods: 3,
  lockPeriod: 0,
  lockPeriodFrequency: "Monthly",
  gracePeriodDays: 5,
  startDate: "2026-01-01",
  status: "Active",
};

function mockTransaction(memberFound: boolean) {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes("FROM users")) {
      return { rows: memberFound ? [{ id: input.memberId, branch_id: "branch-1" }] : [] };
    }
    if (sql.includes("INSERT INTO rd_accounts")) return { rows: [{ account_number: "RD-1" }] };
    if (sql.includes("SELECT id FROM rd_accounts")) return { rows: [{ id: "account-1" }] };
    return { rows: [] };
  });
  vi.spyOn(pool, "connect").mockResolvedValue({ query, release: vi.fn() } as never);
  return query;
}

describe("RD member selection and opening", () => {
  afterEach(() => vi.restoreAllMocks());

  it("lists registered members without requiring or assigning KYC status", async () => {
    const query = vi.spyOn(pool, "query").mockResolvedValue({
      rows: [{ id: input.memberId, member_number: "MF-001", name: "Test Member", branch_name: "Central" }],
    } as never);
    const [member] = await TermDepositRepository.listMembers("MF-001");
    expect(member).toMatchObject({ id: input.memberId, memberNumber: "MF-001" });
    expect(member).not.toHaveProperty("kycStatus");
    expect(query.mock.calls[0]?.[0]).not.toContain("member_kyc");
  });

  it("opens an active RD without a KYC record", async () => {
    const query = mockTransaction(true);
    const account = { id: "RD-1", status: "Active" };
    vi.spyOn(TermDepositRepository, "getAccount").mockResolvedValue({ account, payments: [] });
    await expect(TermDepositRepository.create(input, "admin")).resolves.toEqual(account);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO rd_accounts"),
      expect.arrayContaining([input.memberId, "branch-1", "Active"]));
    expect(query).toHaveBeenCalledWith("COMMIT");
  });

  it("still blocks missing or inactive members", async () => {
    const query = mockTransaction(false);
    await expect(TermDepositRepository.create(input, "admin")).rejects.toMatchObject({ statusCode: 404 });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("<> 'inactive'"), [input.memberId]);
    expect(query).toHaveBeenCalledWith("ROLLBACK");
  });
});
