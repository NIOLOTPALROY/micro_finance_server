import { randomBytes, randomInt } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import { pool } from "../../shared/database/pool";
import { sendMemberActivationOtp } from "../whatsapp/whatsapp-notifications";
import { digestMemberOtp, matchesMemberOtp, normalizeMobileNumber } from "./member-otp-crypto";

interface MemberLoginIdentity extends QueryResultRow {
  id: string;
  mobile_number: string;
  member_status: string | null;
  communication_whatsapp_consent: boolean;
}

interface MemberLoginOtpRow extends QueryResultRow {
  id: string;
  code_salt: string;
  code_hash: string;
  expires_at: Date;
  attempts: number;
}

export class MemberLoginOtpError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "MemberLoginOtpError";
  }
}

function otpSecret(): string {
  const secret = process.env.MEMBER_OTP_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new MemberLoginOtpError(
      "Member sign-in is not configured. Set MEMBER_OTP_SECRET to a random secret of at least 32 characters.",
      503,
    );
  }
  return secret;
}

async function findMemberByMobile(
  client: PoolClient,
  mobile: string,
  lock = false,
): Promise<MemberLoginIdentity | undefined> {
  const result = await client.query<MemberLoginIdentity>(
    `SELECT u.id, personal.mobile_number,
            COALESCE(u.member_status, u.registration_status) AS member_status,
            COALESCE(consent.communication_whatsapp_consent, FALSE)
              AS communication_whatsapp_consent
     FROM users u
     JOIN member_personal_information personal ON personal.user_id = u.id
     LEFT JOIN member_verification_consents consent ON consent.user_id = u.id
     WHERE u.role = 'member'
       AND u.member_number IS NOT NULL
       AND regexp_replace(personal.mobile_number, '[^0-9]', '', 'g')
           IN ($1, '91' || $1)
     LIMIT 2${lock ? " FOR UPDATE OF u" : ""}`,
    [mobile],
  );
  return result.rows.length === 1 ? result.rows[0] : undefined;
}

export async function requestMemberLoginOtp(mobile: string): Promise<void> {
  const secret = otpSecret();
  const digits = normalizeMobileNumber(mobile);
  if (digits.length < 8 || digits.length > 15) return;

  const client = await pool.connect();
  let member: MemberLoginIdentity | undefined;
  let code: string | undefined;
  try {
    await client.query("BEGIN");
    member = await findMemberByMobile(client, digits, true);
    if (
      !member ||
      member.member_status === "inactive" ||
      !member.communication_whatsapp_consent
    ) {
      await client.query("COMMIT");
      return;
    }

    const limits = await client.query<{
      recent_count: string;
      last_requested_at: Date | null;
    }>(
      `SELECT COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')::text
                AS recent_count,
              MAX(created_at) AS last_requested_at
       FROM member_login_otps
       WHERE member_id = $1`,
      [member.id],
    );
    const limit = limits.rows[0];
    if (
      Number(limit?.recent_count ?? 0) >= 3 ||
      (limit?.last_requested_at &&
        Date.now() - new Date(limit.last_requested_at).getTime() < 60_000)
    ) {
      await client.query("COMMIT");
      return;
    }

    code = randomInt(0, 1_000_000).toString().padStart(6, "0");
    const salt = randomBytes(16).toString("hex");
    const digest = digestMemberOtp(secret, member.id, salt, code);
    await client.query(
      `UPDATE member_login_otps
       SET consumed_at = NOW()
       WHERE member_id = $1 AND consumed_at IS NULL`,
      [member.id],
    );
    await client.query(
      `INSERT INTO member_login_otps
         (member_id, code_salt, code_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '10 minutes')`,
      [member.id, salt, digest],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  if (member && code) {
    try {
      await sendMemberActivationOtp(member.mobile_number, code);
    } catch (error) {
      await pool.query(
        `UPDATE member_login_otps
         SET consumed_at = NOW()
         WHERE member_id = $1 AND consumed_at IS NULL`,
        [member.id],
      );
      throw new MemberLoginOtpError(
        error instanceof Error ? error.message : "Could not deliver the sign-in code.",
        503,
      );
    }
  }
}

export async function verifyMemberLoginOtp(
  mobile: string,
  code: string,
): Promise<string | null> {
  const secret = otpSecret();
  const digits = normalizeMobileNumber(mobile);
  if (digits.length < 8 || digits.length > 15 || !/^\d{6}$/.test(code)) {
    return null;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const member = await findMemberByMobile(client, digits, true);
    if (
      !member ||
      member.member_status === "inactive" ||
      !member.communication_whatsapp_consent
    ) {
      await client.query("COMMIT");
      return null;
    }

    const otpResult = await client.query<MemberLoginOtpRow>(
      `SELECT id, code_salt, code_hash, expires_at, attempts
       FROM member_login_otps
       WHERE member_id = $1 AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [member.id],
    );
    const otp = otpResult.rows[0];
    if (
      !otp ||
      otp.attempts >= 5 ||
      new Date(otp.expires_at).getTime() <= Date.now()
    ) {
      if (otp) {
        await client.query(
          "UPDATE member_login_otps SET consumed_at = NOW() WHERE id = $1",
          [otp.id],
        );
      }
      await client.query("COMMIT");
      return null;
    }

    const digest = digestMemberOtp(secret, member.id, otp.code_salt, code);
    if (!matchesMemberOtp(otp.code_hash, digest)) {
      await client.query(
        `UPDATE member_login_otps
         SET attempts = attempts + 1,
             consumed_at = CASE WHEN attempts + 1 >= 5 THEN NOW() ELSE consumed_at END
         WHERE id = $1`,
        [otp.id],
      );
      await client.query("COMMIT");
      return null;
    }

    await client.query(
      "UPDATE member_login_otps SET consumed_at = NOW() WHERE id = $1",
      [otp.id],
    );
    await client.query("COMMIT");
    return member.id;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
