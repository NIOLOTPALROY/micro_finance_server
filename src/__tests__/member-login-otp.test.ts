import { afterEach, describe, expect, it, vi } from "vitest";
import { pool } from "../shared/database/pool";
import * as whatsappNotifications from "../modules/whatsapp/whatsapp-notifications";
import {
  requestMemberLoginOtp,
  verifyMemberLoginOtp,
} from "../modules/auth/member-login-otp.service";

const secretSetting = process.env.MEMBER_OTP_SECRET;

describe("member WhatsApp sign-in codes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    if (secretSetting === undefined) delete process.env.MEMBER_OTP_SECRET;
    else process.env.MEMBER_OTP_SECRET = secretSetting;
  });

  it("sends a one-time code and consumes it after successful verification", async () => {
    process.env.MEMBER_OTP_SECRET = "test-member-otp-secret-0123456789";
    const member = {
      id: "00000000-0000-4000-8000-000000000004",
      mobile_number: "+919000000000",
      member_status: "approved",
      communication_whatsapp_consent: true,
    };
    let savedOtp: {
      id: string;
      code_salt: string;
      code_hash: string;
      expires_at: Date;
      attempts: number;
    } | undefined;
    let sentCode = "";
    let consumed = false;

    const query = vi.fn(async (sql: string, parameters: unknown[] = []) => {
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("SELECT u.id, personal.mobile_number")) {
        return { rows: [member], rowCount: 1 };
      }
      if (sql.includes("SELECT COUNT(*) FILTER")) {
        return { rows: [{ recent_count: "0", last_requested_at: null }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO member_login_otps")) {
        savedOtp = {
          id: "otp-id",
          code_salt: String(parameters[1]),
          code_hash: String(parameters[2]),
          expires_at: new Date(Date.now() + 10 * 60 * 1000),
          attempts: 0,
        };
        return { rows: [], rowCount: 1 };
      }
      if (
        sql.includes("UPDATE member_login_otps") &&
        sql.includes("WHERE member_id = $1")
      ) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SELECT id, code_salt, code_hash, expires_at, attempts")) {
        return { rows: savedOtp ? [savedOtp] : [], rowCount: savedOtp ? 1 : 0 };
      }
      if (sql.includes("UPDATE member_login_otps SET consumed_at = NOW() WHERE id")) {
        consumed = true;
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected OTP query: ${sql}`);
    });
    const client = { query, release: vi.fn() };
    vi.spyOn(pool, "connect").mockResolvedValue(client as never);
    vi.spyOn(whatsappNotifications, "sendMemberActivationOtp")
      .mockImplementation(async (_phone, code) => {
        sentCode = code;
      });

    await requestMemberLoginOtp("9000000000");

    expect(sentCode).toMatch(/^\d{6}$/);
    expect(savedOtp?.code_hash).not.toBe(sentCode);
    expect(whatsappNotifications.sendMemberActivationOtp)
      .toHaveBeenCalledWith(member.mobile_number, sentCode);
    expect(client.release).toHaveBeenCalledOnce();

    const memberId = await verifyMemberLoginOtp("+91 90000 00000", sentCode);

    expect(memberId).toBe(member.id);
    expect(consumed).toBe(true);
    expect(client.release).toHaveBeenCalledTimes(2);
  });
});
