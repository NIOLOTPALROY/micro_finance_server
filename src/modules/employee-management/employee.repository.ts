import type { PoolClient } from "pg";
import { pool } from "../../shared/database/pool";
import { hashPassword } from "../auth/password";
import type {
  CreateEmployeeInput,
  Employee,
  EmployeePermission,
  EmployeeSummary,
  UpdateEmployeeInput,
} from "./employee.types";

async function setPermissions(
  client: PoolClient,
  employeeId: string,
  grantedBy: string,
  permissions: readonly EmployeePermission[],
): Promise<void> {
  await client.query(
    "DELETE FROM employee_permissions WHERE employee_id = $1",
    [employeeId],
  );
  if (!permissions.length) {
    return;
  }
  await client.query(
    `INSERT INTO employee_permissions (employee_id, permission, granted_by)
     SELECT $1, p.permission, $3
     FROM unnest($2::varchar[]) AS p(permission)`,
    [employeeId, permissions, grantedBy],
  );
}

async function getEmployee(
  client: PoolClient,
  id: string,
): Promise<Employee | undefined> {
  const result = await client.query<Employee>(
    `SELECT u.id, p.employee_number, u.name, p.first_name, p.last_name,
            u.email, p.mobile_number, u.branch_id, b.name AS branch_name,
            p.joining_date, p.department, p.designation,
            COALESCE(u.employee_status, 'inactive') AS status,
            p.date_of_birth, p.gender,
            p.emergency_contact, p.present_address, p.permanent_address,
            p.state, p.district, p.pin_code, p.reporting_manager,
            p.employment_type, p.probation_period,
            COALESCE(
              array_agg(ep.permission ORDER BY ep.permission)
                FILTER (WHERE ep.permission IS NOT NULL),
              ARRAY[]::varchar[]
            ) AS permissions,
            u.created_at, u.updated_at
     FROM users AS u
     JOIN employee_profiles AS p ON p.employee_id = u.id
     LEFT JOIN branches AS b ON b.id = u.branch_id
     LEFT JOIN employee_permissions AS ep ON ep.employee_id = u.id
     WHERE u.id = $1 AND u.role = 'employee'
     GROUP BY u.id, p.employee_id, b.id`,
    [id],
  );
  return result.rows[0];
}

async function rollbackAndRethrow(
  client: PoolClient,
  error: unknown,
): Promise<never> {
  try {
    await client.query("ROLLBACK");
  } catch (rollbackError) {
    throw new AggregateError(
      [error, rollbackError],
      "Employee transaction failed and rollback also failed",
    );
  }
  throw error;
}

const profileColumnByInput = {
  first_name: "first_name",
  last_name: "last_name",
  mobile_number: "mobile_number",
  joining_date: "joining_date",
  department: "department",
  designation: "designation",
  date_of_birth: "date_of_birth",
  gender: "gender",
  emergency_contact: "emergency_contact",
  present_address: "present_address",
  permanent_address: "permanent_address",
  state: "state",
  district: "district",
  pin_code: "pin_code",
  reporting_manager: "reporting_manager",
  employment_type: "employment_type",
  probation_period: "probation_period",
} as const;

export class EmployeeRepository {
  static async create(
    input: CreateEmployeeInput,
    actorId: string,
  ): Promise<Employee> {
    const securePasswordHash = await hashPassword(input.password);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO users (
           name, email, password_hash, role, employee_status, branch_id,
           created_by, updated_by
         )
         VALUES ($1, $2, $3, 'employee', 'active', $4, $5, $5)
         RETURNING id`,
        [
          `${input.first_name.trim()} ${input.last_name.trim()}`.trim(),
          input.email.trim().toLowerCase(),
          securePasswordHash,
          input.branch_id,
          actorId,
        ],
      );
      const employeeId = inserted.rows[0]?.id;
      if (!employeeId) {
        throw new Error("Employee user insert did not return an ID");
      }

      await client.query(
        `INSERT INTO employee_profiles (
           employee_id, first_name, last_name, date_of_birth, gender,
           mobile_number, emergency_contact, present_address,
           permanent_address, state, district, pin_code, joining_date,
           department, designation, reporting_manager, employment_type,
           probation_period
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
           $14, $15, $16, $17, $18
         )`,
        [
          employeeId,
          input.first_name.trim(),
          input.last_name.trim(),
          input.date_of_birth ?? null,
          input.gender ?? null,
          input.mobile_number.trim(),
          input.emergency_contact ?? null,
          input.present_address ?? null,
          input.permanent_address ?? null,
          input.state ?? null,
          input.district ?? null,
          input.pin_code ?? null,
          input.joining_date,
          input.department.trim(),
          input.designation.trim(),
          input.reporting_manager ?? null,
          input.employment_type.trim(),
          input.probation_period ?? null,
        ],
      );

      await setPermissions(client, employeeId, actorId, input.permissions);
      const employee = await getEmployee(client, employeeId);
      if (!employee) {
        throw new Error("Created employee could not be loaded");
      }

      await client.query("COMMIT");
      return employee;
    } catch (error) {
      return rollbackAndRethrow(client, error);
    } finally {
      client.release();
    }
  }

  static async findPage(): Promise<EmployeeSummary[]> {
    const result = await pool.query<EmployeeSummary>(
      `SELECT u.id, p.employee_number, p.first_name, p.last_name, u.email,
              p.mobile_number, u.branch_id, b.name AS branch_name,
              p.joining_date, p.department, p.designation,
              COALESCE(u.employee_status, 'inactive') AS status,
              u.created_at, u.updated_at
       FROM users AS u
       JOIN employee_profiles AS p ON p.employee_id = u.id
       LEFT JOIN branches AS b ON b.id = u.branch_id
       WHERE u.role = 'employee'
       ORDER BY u.created_at DESC, u.id DESC`,
    );
    return result.rows;
  }

  static async findById(id: string): Promise<Employee | undefined> {
    const client = await pool.connect();
    try {
      return await getEmployee(client, id);
    } finally {
      client.release();
    }
  }

  static async update(
    id: string,
    input: UpdateEmployeeInput,
    actorId: string,
  ): Promise<Employee | undefined> {
    const securePasswordHash = input.password
      ? await hashPassword(input.password)
      : undefined;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const current = await client.query<{
        first_name: string;
        last_name: string;
      }>(
        `SELECT p.first_name, p.last_name
         FROM users AS u
         JOIN employee_profiles AS p ON p.employee_id = u.id
         WHERE u.id = $1 AND u.role = 'employee'
         FOR UPDATE OF u`,
        [id],
      );
      if (!current.rows[0]) {
        await client.query("ROLLBACK");
        return undefined;
      }

      const assignments = ["updated_by = $1", "updated_at = NOW()"];
      const values: unknown[] = [actorId];
      if (input.email !== undefined) {
        values.push(input.email.trim().toLowerCase());
        assignments.push(`email = $${values.length}`);
      }
      if (securePasswordHash !== undefined) {
        values.push(securePasswordHash);
        assignments.push(`password_hash = $${values.length}`);
      }
      if (input.status !== undefined) {
        values.push(input.status);
        assignments.push(`employee_status = $${values.length}`);
      }
      if (input.branch_id !== undefined) {
        values.push(input.branch_id);
        assignments.push(`branch_id = $${values.length}`);
      }
      if (input.first_name !== undefined || input.last_name !== undefined) {
        const firstName = input.first_name ?? current.rows[0].first_name;
        const lastName = input.last_name ?? current.rows[0].last_name;
        values.push(`${firstName.trim()} ${lastName.trim()}`.trim());
        assignments.push(`name = $${values.length}`);
      }

      values.push(id);
      const updated = await client.query<{ id: string }>(
        `UPDATE users
         SET ${assignments.join(", ")}
         WHERE id = $${values.length} AND role = 'employee'
         RETURNING id`,
        values,
      );
      if (!updated.rows[0]) {
        await client.query("ROLLBACK");
        return undefined;
      }

      const profileAssignments: string[] = [];
      const profileValues: unknown[] = [];
      const profileChanges = [
        ["first_name", input.first_name],
        ["last_name", input.last_name],
        ["mobile_number", input.mobile_number],
        ["joining_date", input.joining_date],
        ["department", input.department],
        ["designation", input.designation],
        ["date_of_birth", input.date_of_birth],
        ["gender", input.gender],
        ["emergency_contact", input.emergency_contact],
        ["present_address", input.present_address],
        ["permanent_address", input.permanent_address],
        ["state", input.state],
        ["district", input.district],
        ["pin_code", input.pin_code],
        ["reporting_manager", input.reporting_manager],
        ["employment_type", input.employment_type],
        ["probation_period", input.probation_period],
      ] as const;
      const trimmedFields = new Set([
        "first_name",
        "last_name",
        "mobile_number",
        "department",
        "designation",
        "employment_type",
      ]);
      for (const [inputKey, value] of profileChanges) {
        if (value === undefined) {
          continue;
        }
        profileValues.push(typeof value === "string" && trimmedFields.has(inputKey)
          ? value.trim()
          : value);
        profileAssignments.push(
          `${profileColumnByInput[inputKey]} = $${profileValues.length}`,
        );
      }
      if (profileAssignments.length) {
        profileValues.push(id);
        await client.query(
          `UPDATE employee_profiles
           SET ${profileAssignments.join(", ")}
           WHERE employee_id = $${profileValues.length}`,
          profileValues,
        );
      }

      if (input.permissions !== undefined) {
        await setPermissions(client, id, actorId, input.permissions);
      }
      const employee = await getEmployee(client, id);
      if (!employee) {
        throw new Error("Updated employee could not be loaded");
      }

      await client.query("COMMIT");
      return employee;
    } catch (error) {
      return rollbackAndRethrow(client, error);
    } finally {
      client.release();
    }
  }

  static async deactivate(id: string, actorId: string): Promise<boolean> {
    const result = await pool.query(
      `UPDATE users
       SET employee_status = 'inactive',
           updated_by = $2,
           updated_at = NOW()
       WHERE id = $1
         AND role = 'employee'
         AND employee_status = 'active'
       RETURNING id`,
      [id, actorId],
    );
    return result.rowCount === 1;
  }
}
