import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { hashPassword, verifyPassword } from "../modules/auth/password";

describe("password verification", () => {
  it("hashes new passwords with scrypt and verifies them", async () => {
    const password = "A-long-initial-password";
    const hash = await hashPassword(password);

    expect(hash).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    await expect(verifyPassword(password, hash)).resolves.toBe(true);
    await expect(verifyPassword("incorrect-password", hash)).resolves.toBe(false);
  });

  it("continues to verify legacy SHA-256 password hashes", async () => {
    const legacyHash = createHash("sha256")
      .update("legacy-password")
      .digest("hex");

    await expect(verifyPassword("legacy-password", legacyHash)).resolves.toBe(true);
    await expect(verifyPassword("incorrect-password", legacyHash)).resolves.toBe(false);
  });
});
