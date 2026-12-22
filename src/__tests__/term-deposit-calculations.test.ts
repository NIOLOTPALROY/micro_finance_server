import { describe, expect, it } from "vitest";
import {
  calculateEarlyClosurePayout,
  calculateMaturity,
} from "../modules/term-deposit-management/term-deposit.repository";

describe("term deposit calculations", () => {
  it("uses calendar-month dates and returns principal when the rate is zero", () => {
    expect(calculateMaturity(1_000, 0, 12, "Monthly", "2024-01-31")).toEqual({
      maturityDate: "2025-01-31",
      maturityAmount: 12_000,
      interestEarned: 0,
    });
  });

  it("reduces the annual rate by one percentage point for server-calculated early closure", () => {
    expect(calculateEarlyClosurePayout(
      [{ amount: 1_000, receivedAt: "2025-01-01T00:00:00.000Z" }],
      6,
      "2026-01-01",
    )).toBe(1_050.95);
  });

  it("does not accrue early-closure interest before a payment is received", () => {
    expect(calculateEarlyClosurePayout(
      [{ amount: 1_000, receivedAt: "2026-01-02T00:00:00.000Z" }],
      6,
      "2026-01-01",
    )).toBe(1_000);
  });
});
