import { afterEach, describe, expect, it } from "vitest";
import {
  decryptEmployeeBankDetails,
  emptyEmployeeBankDetails,
  encryptEmployeeBankDetails,
} from "../modules/employee-management/employee-bank-data";

const originalKey = process.env.MEMBER_DATA_ENCRYPTION_KEY;

afterEach(() => {
  if (originalKey === undefined) {
    delete process.env.MEMBER_DATA_ENCRYPTION_KEY;
  } else {
    process.env.MEMBER_DATA_ENCRYPTION_KEY = originalKey;
  }
});

describe("employee bank details encryption", () => {
  it("encrypts the complete bank object using the configured AES-256-GCM key", () => {
    process.env.MEMBER_DATA_ENCRYPTION_KEY = "11".repeat(32);
    const bank = {
      ...emptyEmployeeBankDetails(),
      bank_name: "Example Bank",
      bank_account_number: "123456789012",
      bank_ifsc_code: "EXAM0000123",
    };
    const encrypted = encryptEmployeeBankDetails(bank);

    expect(encrypted.ciphertext.toString("utf8")).not.toContain("123456789012");
    expect(decryptEmployeeBankDetails(encrypted)).toEqual(bank);
  });

  it("fails closed when the encryption key is missing", () => {
    delete process.env.MEMBER_DATA_ENCRYPTION_KEY;

    expect(() => encryptEmployeeBankDetails(emptyEmployeeBankDetails())).toThrow(
      expect.objectContaining({
        name: "EmployeeBankEncryptionConfigurationError",
        statusCode: 503,
      }),
    );
  });
});
