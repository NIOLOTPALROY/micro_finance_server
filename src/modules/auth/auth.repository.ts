import { pool } from "../../shared/database/pool";
import type { UserRole } from "./auth.types";

function normalizeMobileNumber(mobile: string): string {
  const digits = mobile.replace(/\D/g, "");
  return digits.length === 12 && digits.startsWith("91")
    ? digits.slice(2)
    : digits;
}

export interface User {
  id: string;
  email: string | null;
  name: string;
  password_hash: string | null;
  role: UserRole;
  member_status?: string | null;
  employee_status?: string | null;
  created_at: Date;
  updated_at: Date;
}

export class AuthUserRepository {
  static async findByEmail(email: string): Promise<User | undefined> {
    const result = await pool.query(
      "SELECT * FROM users WHERE email = $1",
      [email],
    );
    return result.rows[0] as User | undefined;
  }

  static async findMemberByMobile(mobile: string): Promise<User | undefined> {
    const digits = normalizeMobileNumber(mobile);
    if (digits.length < 8 || digits.length > 15) return undefined;
    const result = await pool.query(
      `SELECT *
       FROM users u
       JOIN member_personal_information p ON p.user_id = u.id
       WHERE u.role = 'member'
         AND u.member_number IS NOT NULL
         AND regexp_replace(p.mobile_number, '[^0-9]', '', 'g') IN ($1, '91' || $1)
       LIMIT 2`,
      [digits],
    );
    if (result.rows.length !== 1) return undefined;
    return result.rows[0] as User;
  }

  static async findEmployeeByMobile(mobile: string): Promise<User | undefined> {
    const digits = normalizeMobileNumber(mobile);
    if (digits.length < 8 || digits.length > 15) return undefined;
    const result = await pool.query(
      `SELECT u.*
       FROM users u
       JOIN employee_profiles p ON p.employee_id = u.id
       WHERE u.role = 'employee'
         AND u.employee_status = 'active'
         AND regexp_replace(p.mobile_number, '[^0-9]', '', 'g') IN ($1, '91' || $1)
       LIMIT 2`,
      [digits],
    );
    if (result.rows.length !== 1) return undefined;
    return result.rows[0] as User;
  }

  static async findById(id: string): Promise<User | undefined> {
    const result = await pool.query(
      "SELECT * FROM users WHERE id = $1",
      [id]
    );
    return result.rows[0] as User | undefined;
  }

  static async findEmployeePermissions(id: string): Promise<string[]> {
    const result = await pool.query<{ permission: string }>(
      `SELECT ep.permission
       FROM users AS u
       JOIN employee_permissions AS ep ON ep.employee_id = u.id
       WHERE u.id = $1
         AND u.role = 'employee'
         AND u.employee_status = 'active'
       ORDER BY ep.permission`,
      [id],
    );
    return result.rows.map((row) => row.permission);
  }
}
