import { createHmac, timingSafeEqual } from "node:crypto";

export function normalizeMobileNumber(mobile: string): string {
  const digits = mobile.replace(/\D/g, "");
  return digits.startsWith("91") && digits.length === 12
    ? digits.slice(2)
    : digits;
}

export function digestMemberOtp(
  secret: string,
  memberId: string,
  salt: string,
  code: string,
): string {
  return createHmac("sha256", secret)
    .update(`${memberId}:${salt}:${code}`)
    .digest("hex");
}

export function matchesMemberOtp(expectedHex: string, actualHex: string): boolean {
  const expected = Buffer.from(expectedHex, "hex");
  const actual = Buffer.from(actualHex, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
