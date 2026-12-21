import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import { pool } from "../../shared/database/pool";
import { sendMemberActivationOtp } from "../whatsapp/whatsapp-notifications";
import { hashPassword } from "./password";

interface MemberIdentityRow extends QueryResultRow {
  id: string;
  mobile_number: string;
  password_hash: string | null;
  member_status: string | null;
  communication_whatsapp_consent: boolean;
}

interface ActivationOtpRow extends QueryResultRow {
  id: string;
  code_salt: string;
  code_hash: string;
  expires_at: Date;
  attempts: number;
}

export class MemberActivationError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "MemberActivationError";
  }
}

function otpSecret(): string {
  const secret = process.env.MEMBER_OTP_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new MemberActivationError(
      "Member activation is not configured. Set MEMBER_OTP_SECRET to a random secret of at least 32 characters.",
      503,
    );
  }
  return secret;
}

function normalizedMobile(mobile: string): string {
  const digits = mobile.replace(/\D/g, "");
  return digits.startsWith("91") && digits.length === 12 ? digits.slice(2) : digits;
}

function otpDigest(memberId: string, salt: string, code: string): string {
  return createHmac("sha256", otpSecret())
    .update(`${memberId}:${salt}:${code}`)
    .digest("hex");
}

function matchesOtp(expectedHex: string, actualHex: string): boolean {
  const expected = Buffer.from(expectedHex, "hex");
  const actual = Buffer.from(actualHex, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

async function findMemberByMobile(
  client: PoolClient,
  mobile: string,
  lock = false,
): Promise<MemberIdentityRow | undefined> {
  const result = await client.query<MemberIdentityRow>(
    `SELECT u.id, p.mobile_number, u.password_hash,
            COALESCE(u.member_status, u.registration_status) AS member_status,
            COALESCE(consent.communication_whatsapp_consent, FALSE)
              AS communication_whatsapp_consent
     FROM users u
     JOIN member_personal_information p ON p.user_id = u.id
     LEFT JOIN member_verification_consents consent ON consent.user_id = u.id
     WHERE u.role = 'member'
       AND u.member_number IS NOT NULL
       AND regexp_replace(p.mobile_number, '[^0-9]', '', 'g') IN ($1, '91' || $1)
     LIMIT 2${lock ? " FOR UPDATE OF u" : ""}`,
    [mobile],
  );
  return result.rows.length === 1 ? result.rows[0] : undefined;
}

export async function requestMemberActivationOtp(mobile: string): Promise<void> {
  otpSecret();
  const digits = normalizedMobile(mobile);
  if (digits.length < 8 || digits.length > 15) return;

  const client = await pool.connect();
  let member: MemberIdentityRow | undefined;
  let code: string | undefined;
  try {
    await client.query("BEGIN");
    member = await findMemberByMobile(client, digits, true);
    if (
      !member ||
      member.password_hash ||
      member.member_status === "inactive" ||
      !member.communication_whatsapp_consent
    ) {
      await client.query("COMMIT");
      return;
    }

    const limits = await client.query<{ recent_count: string; last_requested_at: Date | null }>(
      `SELECT COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')::text
                AS recent_count,
              MAX(created_at) AS last_requested_at
       FROM member_activation_otps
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
    const digest = otpDigest(member.id, salt, code);
    await client.query(
      `UPDATE member_activation_otps
       SET consumed_at = NOW()
       WHERE member_id = $1 AND consumed_at IS NULL`,
      [member.id],
    );
    await client.query(
      `INSERT INTO member_activation_otps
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
        `UPDATE member_activation_otps
         SET consumed_at = NOW()
         WHERE member_id = $1 AND consumed_at IS NULL`,
        [member.id],
      );
      throw new MemberActivationError(
        error instanceof Error ? error.message : "Could not deliver the activation code.",
        503,
      );
    }
  }
}

export async function activateMemberPassword(
  mobile: string,
  code: string,
  password: string,
): Promise<boolean> {
  otpSecret();
  const digits = normalizedMobile(mobile);
  if (digits.length < 8 || digits.length > 15) return false;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const member = await findMemberByMobile(client, digits, true);
    if (
      !member ||
      member.password_hash ||
      member.member_status === "inactive"
    ) {
      await client.query("COMMIT");
      return false;
    }

    const otpResult = await client.query<ActivationOtpRow>(
      `SELECT id, code_salt, code_hash, expires_at, attempts
       FROM member_activation_otps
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
          "UPDATE member_activation_otps SET consumed_at = NOW() WHERE id = $1",
          [otp.id],
        );
      }
      await client.query("COMMIT");
      return false;
    }

    const submittedDigest = otpDigest(member.id, otp.code_salt, code);
    if (!matchesOtp(otp.code_hash, submittedDigest)) {
      await client.query(
        `UPDATE member_activation_otps
         SET attempts = attempts + 1,
             consumed_at = CASE WHEN attempts + 1 >= 5 THEN NOW() ELSE consumed_at END
         WHERE id = $1`,
        [otp.id],
      );
      await client.query("COMMIT");
      return false;
    }

    const passwordHash = await hashPassword(password);
    const update = await client.query(
      `UPDATE users
       SET password_hash = $2, updated_at = NOW()
       WHERE id = $1 AND role = 'member' AND password_hash IS NULL`,
      [member.id, passwordHash],
    );
    if (update.rowCount !== 1) {
      await client.query("ROLLBACK");
      return false;
    }
    await client.query(
      "UPDATE member_activation_otps SET consumed_at = NOW() WHERE id = $1",
      [otp.id],
    );
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
