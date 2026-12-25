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

  static async findEmployeeByIdentifier(value: string): Promise<User | undefined> {
    const identifier = value.trim();
    if (/^[+\d() -]+$/.test(identifier)) return this.findEmployeeByMobile(identifier);
    const email = identifier.includes("@");
    if (!email && !/^EMP-\d+$/i.test(identifier)) return undefined;

    const result = await pool.query<User>(
      `SELECT u.*
       FROM users u
       JOIN employee_profiles p ON p.employee_id = u.id
       WHERE u.role = 'employee' AND u.employee_status = 'active'
         AND ${email ? "lower(u.email) = lower($1)" : "p.employee_number = $1"}
       LIMIT 2`,
      [email ? identifier : identifier.toUpperCase()],
    );
    return result.rows.length === 1 ? result.rows[0] : undefined;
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

  static async findOwnPhoto(id: string, role: "member" | "employee") {
    const query = role === "member"
      ? `SELECT p.photograph_reference AS reference
         FROM users u
         JOIN member_personal_information p ON p.user_id = u.id
         WHERE u.id = $1 AND u.role = 'member' AND u.member_number IS NOT NULL
           AND COALESCE(u.member_status, u.registration_status, '') <> 'inactive'`
      : `SELECT u.id::text AS reference FROM users u
         WHERE u.id = $1 AND u.role = 'employee' AND u.employee_status = 'active'`;
    const result = await pool.query<{ reference: string | null }>(query, [id]);
    return result.rows[0];
  }

  static async findOwnProfile(id: string, role: "employee" | "member") {
    // Self-service profiles intentionally exclude credentials, bank records and document references.
    const query = role === "employee"
      ? `SELECT u.name, u.role, p.employee_number AS profile_number,
                u.employee_status AS status, b.name AS branch_name,
                p.mobile_number, u.email, p.emergency_contact,
                p.joining_date::text AS start_date, p.department, p.designation,
                p.employment_type, p.reporting_manager, p.probation_period,
                p.date_of_birth::text AS date_of_birth, p.gender,
                p.present_address, p.permanent_address, p.state, p.district, p.pin_code
         FROM users u
         JOIN employee_profiles p ON p.employee_id = u.id
         LEFT JOIN branches b ON b.id = u.branch_id
         WHERE u.id = $1 AND u.role = 'employee' AND u.employee_status = 'active'`
      : `SELECT u.name, u.role, u.member_number AS profile_number,
                COALESCE(u.member_status, u.registration_status, 'draft') AS status,
                u.registration_status, u.registration_date::text AS start_date,
                b.name AS branch_name, p.mobile_number, p.alternate_mobile_number,
                p.contact_email AS email, p.date_of_birth::text AS date_of_birth,
                p.gender, p.father_or_husband_name, p.marital_status,
                a.present_address, k.kyc_status, agent.name AS registered_by
         FROM users u
         JOIN member_personal_information p ON p.user_id = u.id
         LEFT JOIN branches b ON b.id = u.branch_id
         LEFT JOIN member_addresses a ON a.user_id = u.id
         LEFT JOIN member_kyc k ON k.user_id = u.id
         LEFT JOIN users agent ON agent.id = u.registered_by_employee_id AND agent.role = 'employee'
         WHERE u.id = $1 AND u.role = 'member' AND u.member_number IS NOT NULL
           AND COALESCE(u.member_status, u.registration_status, '') <> 'inactive'`;
    const result = await pool.query<Record<string, string | null>>(query, [id]);
    return result.rows[0];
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
